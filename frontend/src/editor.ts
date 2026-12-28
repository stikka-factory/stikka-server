/**
 * editor.ts — Canvas-based label rendering pipeline.
 *
 * All image processing runs entirely in the browser:
 *   source image → resize/crop → adjust levels → dither/comic → text overlay → barcode overlay → [circle mask]
 *
 * The finished canvas is returned to the caller who can display it as a preview
 * or send it to the Go server for printing.
 */

import * as bwipjs from 'bwip-js/browser'
import type { AppState, PrinterInfo, FontInfo, TextElement } from './types'

// ── Font loading ─────────────────────────────────────────────────────────────

// Keyed by font name; stores the in-flight or completed load promise.
const fontLoadPromises = new Map<string, Promise<void>>()

// Canvas 2D text has no font-feature-settings knob of its own -- fillText()
// only ever shapes with whatever a FontFace's own featureSettings descriptor
// requests (CSS Font Loading spec), since there's no per-draw-call override
// the way CSS has for DOM text. A default-constructed FontFace leaves this
// at 'normal', which only turns on a script's default GSUB features (liga/
// clig/calt/kern) -- ligature/swash/stylistic-set/character-variant glyphs a
// font defines as opt-in stay off. Requesting every such tag here is safe as
// a blanket default: a font that doesn't define a given tag just ignores it.
// Deliberately excluded: tags that transform text rather than add a display
// variant of the same text (smcp/c2sc small-caps, onum/lnum figure style,
// subs/sups/ordn positional forms) -- those should stay opt-in per-run, not
// silently on for every label.
const OPENTYPE_FEATURE_SETTINGS = [
  'liga', 'dlig', 'hlig', 'clig', 'calt', 'kern', 'swsh', 'cswh', 'salt', 'hist', 'locl',
  ...Array.from({ length: 20 }, (_, i) => `ss${String(i + 1).padStart(2, '0')}`),
  ...Array.from({ length: 20 }, (_, i) => `cv${String(i + 1).padStart(2, '0')}`),
].map(tag => `"${tag}" 1`).join(', ')

export function loadFont(info: FontInfo): Promise<void> {
  if (!fontLoadPromises.has(info.name)) {
    const p = (async () => {
      const face = new FontFace(info.name, `url(${encodeURI(info.path)})`, {
        featureSettings: OPENTYPE_FEATURE_SETTINGS,
      })
      await face.load()
      document.fonts.add(face)
    })().catch(() => {
      console.warn(`Could not load font "${info.name}" from ${info.path}`)
    })
    fontLoadPromises.set(info.name, p)
  }
  return fontLoadPromises.get(info.name)!
}

export async function loadAllFonts(fonts: FontInfo[]): Promise<void> {
  await Promise.all(fonts.map(loadFont))
}

// ── Image loading helper ─────────────────────────────────────────────────────

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = reject
    img.src = src
  })
}

// ── Canvas dimensions ────────────────────────────────────────────────────────

function labelDimensions(
  printer: PrinterInfo,
  srcW?: number,
  srcH?: number,
): { w: number; h: number } {
  const dpi = printer.dpi
  const widthPx = Math.round((printer.label.width / 25.4) * dpi)

  if (printer.label.length > 0) {
    return { w: widthPx, h: Math.round((printer.label.length / 25.4) * dpi) }
  }
  // Continuous label: derive height from source image aspect ratio
  if (srcW && srcH && srcW > 0) {
    return { w: widthPx, h: Math.round((srcH / srcW) * widthPx) }
  }
  // No image: square fallback
  return { w: widthPx, h: widthPx }
}

// ── Step 1: Draw source image onto canvas (resize / crop) ────────────────────

/** Pre-rotate a source image by a multiple of 90°, returning an OffscreenCanvas. */
function rotateSourceImage(
  img: HTMLImageElement,
  angle: number,
): { src: OffscreenCanvas; srcW: number; srcH: number } {
  const norm = ((angle % 360) + 360) % 360
  const sw = img.naturalWidth
  const sh = img.naturalHeight
  const swap = norm === 90 || norm === 270
  const rw = swap ? sh : sw
  const rh = swap ? sw : sh
  const rc = new OffscreenCanvas(rw, rh)
  const rx = rc.getContext('2d') as OffscreenCanvasRenderingContext2D
  rx.translate(rw / 2, rh / 2)
  rx.rotate((norm * Math.PI) / 180)
  rx.drawImage(img, -sw / 2, -sh / 2)
  return { src: rc, srcW: rw, srcH: rh }
}

function drawSourceImage(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource,
  srcW: number,
  srcH: number,
  canvasW: number,
  canvasH: number,
  crop: boolean,
  offsetX: number,
  offsetY: number,
): void {
  const srcRatio = srcW / srcH
  const dstRatio = canvasW / canvasH

  let sw: number, sh: number, sx: number, sy: number

  if (crop) {
    if (srcRatio > dstRatio) {
      sh = srcH
      sw = sh * dstRatio
    } else {
      sw = srcW
      sh = sw / dstRatio
    }
    sx = (srcW - sw) / 2 + offsetX
    sy = (srcH - sh) / 2 + offsetY
    sx = Math.max(0, Math.min(sx, srcW - sw))
    sy = Math.max(0, Math.min(sy, srcH - sh))
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvasW, canvasH)
  } else {
    // Letterbox
    let dw: number, dh: number
    if (srcRatio > dstRatio) {
      dw = canvasW
      dh = canvasW / srcRatio
    } else {
      dh = canvasH
      dw = canvasH * srcRatio
    }
    const dx = (canvasW - dw) / 2 + offsetX
    const dy = (canvasH - dh) / 2 + offsetY
    ctx.drawImage(img, dx, dy, dw, dh)
  }
}

// ── Step 2: Apply levels + contrast ─────────────────────────────────────────

function applyLevels(
  data: Uint8ClampedArray,
  blackPoint: number,
  whitePoint: number,
  contrast: number,
): void {
  const range = whitePoint - blackPoint || 1
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      let v = data[i + c]
      // Levels
      v = Math.max(0, Math.min(255, ((v - blackPoint) / range) * 255))
      // Contrast around midpoint 128
      if (contrast !== 1.0) {
        v = 128 + (v - 128) * contrast
        v = Math.max(0, Math.min(255, v))
      }
      data[i + c] = v
    }
  }
}

// ── Step 3a: Floyd–Steinberg dithering ──────────────────────────────────────

/** Flatten to luminance without thresholding -- used for the preview render. */
function toGrayscale(data: Uint8ClampedArray, width: number, height: number): void {
  for (let i = 0; i < width * height; i++) {
    const v = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]
    data[i * 4] = v
    data[i * 4 + 1] = v
    data[i * 4 + 2] = v
  }
}

export function floydSteinbergDither(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): void {
  // Convert to grayscale float buffer
  const gray = new Float32Array(width * height)
  for (let i = 0; i < width * height; i++) {
    gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x
      const old = gray[idx]
      const newVal = old < 128 ? 0 : 255
      const err = old - newVal
      gray[idx] = newVal
      if (x + 1 < width) gray[idx + 1] += err * (7 / 16)
      if (y + 1 < height) {
        if (x > 0) gray[idx + width - 1] += err * (3 / 16)
        gray[idx + width] += err * (5 / 16)
        if (x + 1 < width) gray[idx + width + 1] += err * (1 / 16)
      }
    }
  }

  for (let i = 0; i < width * height; i++) {
    const v = gray[i] > 128 ? 255 : 0
    data[i * 4] = v
    data[i * 4 + 1] = v
    data[i * 4 + 2] = v
  }
}

// ── Step 3b: Comic / cel-shading filter ─────────────────────────────────────

function boxBlur(gray: Float32Array, width: number, height: number, radius: number): Float32Array {
  const out = new Float32Array(gray.length)
  const r = radius
  // Horizontal pass
  const tmp = new Float32Array(gray.length)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0, count = 0
      for (let dx = -r; dx <= r; dx++) {
        const nx = x + dx
        if (nx >= 0 && nx < width) { sum += gray[y * width + nx]; count++ }
      }
      tmp[y * width + x] = sum / count
    }
  }
  // Vertical pass
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0, count = 0
      for (let dy = -r; dy <= r; dy++) {
        const ny = y + dy
        if (ny >= 0 && ny < height) { sum += tmp[ny * width + x]; count++ }
      }
      out[y * width + x] = sum / count
    }
  }
  return out
}

function comicFilter(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  blackPoint: number,
): void {
  // 1. Grayscale
  const gray = new Float32Array(width * height)
  for (let i = 0; i < width * height; i++) {
    gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]
  }

  // 2. Blur
  const blurred = boxBlur(gray, width, height, 2)

  // 3. Posterize to 6 levels (0, 51, 102, 153, 204, 255)
  const posterized = new Float32Array(width * height)
  for (let i = 0; i < posterized.length; i++) {
    posterized[i] = Math.round(blurred[i] / 51) * 51
  }

  // 4. Edge detection (Sobel) on blurred
  const edgeThreshold = 5 + (blackPoint / 255) * 122
  const ink = new Uint8Array(width * height)
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const g = (py: number, px: number) => blurred[py * width + px]
      const gx = (
        -g(y - 1, x - 1) + g(y - 1, x + 1) +
        -2 * g(y, x - 1) + 2 * g(y, x + 1) +
        -g(y + 1, x - 1) + g(y + 1, x + 1)
      )
      const gy = (
        -g(y - 1, x - 1) - 2 * g(y - 1, x) - g(y - 1, x + 1) +
        g(y + 1, x - 1) + 2 * g(y + 1, x) + g(y + 1, x + 1)
      )
      const mag = Math.sqrt(gx * gx + gy * gy)
      ink[y * width + x] = mag >= edgeThreshold ? 1 : 0
    }
  }

  // 5. Composite: posterized tones + ink edges
  for (let i = 0; i < width * height; i++) {
    const v = ink[i] ? 0 : posterized[i]
    data[i * 4] = v
    data[i * 4 + 1] = v
    data[i * 4 + 2] = v
  }
}

// ── Step 4: Text overlay ─────────────────────────────────────────────────────

function fitSingleLineFontSize(
  measureCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  text: string,
  fontFamily: string,
  maxWidth: number,
  minSize = 8,
  maxSize = 200,
): number {
  const ref = 100
  measureCtx.font = `${ref}px ${fontFamily}`
  const refWidth = measureCtx.measureText(text).width || 1
  return Math.min(maxSize, Math.max(minSize, (maxWidth / refWidth) * ref))
}

// Width (in unrotated text space) at which to wrap a text element. Normally
// the label's pixel width. On endless labels the canvas grows along the
// label length, so rotated text only has to fit the label width *after*
// rotation: a line of width W and height H at angle a spans
// W*|cos a| + H*|sin a| across. At (near) 90/270 deg that's unlimited, so
// the text never wraps and the label just gets longer as the font grows.
function textWrapWidth(
  canvasWidth: number,
  rotateText: number,
  lineHeight: number,
  growable: boolean,
): number {
  const margin = 8
  const avail = Math.max(20, canvasWidth - margin * 2)
  const angle = (rotateText % 360 + 360) % 360
  if (!growable || angle === 0 || angle === 180) return avail
  const rad = (angle * Math.PI) / 180
  const cos = Math.abs(Math.cos(rad))
  const sin = Math.abs(Math.sin(rad))
  if (cos < 1e-3) return Infinity
  return Math.max(20, (avail - lineHeight * sin) / cos)
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    const words = paragraph.split(' ').filter(Boolean)
    if (!words.length) { lines.push(''); continue }
    let current = words[0]
    for (const word of words.slice(1)) {
      const test = current + ' ' + word
      if (ctx.measureText(test).width <= maxWidth) {
        current = test
      } else {
        lines.push(current)
        current = word
      }
    }
    lines.push(current)
  }
  return lines
}

interface TextLayout {
  size: number
  fontSpec: string
  lines: string[]
  lineMetrics: TextMetrics[]
  lineHeights: number[]
  lineWidths: number[]
  lineSpacing: number
  blockW: number
  blockH: number
  strokeW: number
  pad: number
}

async function loadTextFont(fontName: string, fontSpec: string): Promise<void> {
  // Wait for the specific font's load promise to settle, then confirm it's
  // usable for canvas rendering via document.fonts.load().
  if (fontName) {
    const p = fontLoadPromises.get(fontName)
    if (p) await p
  }
  await document.fonts.load(fontSpec).catch(() => {})
}

// Lines and block size of a text element at a given font size. maxWidth is
// the wrap width (Infinity: break at newlines only).
function layoutText(ctx: CanvasRenderingContext2D, el: TextElement, size: number, maxWidth: number): TextLayout {
  const fontSpec = el.fontName ? `${size}px "${el.fontName}"` : `${size}px sans-serif`
  ctx.font = fontSpec
  const lines = wrapText(ctx, el.text.trim(), maxWidth)
  const lineSpacing = Math.max(2, size / 5)
  const lineMetrics = lines.map(l => ctx.measureText(l))
  const lineHeights = lineMetrics.map(m =>
    (m.actualBoundingBoxAscent ?? size) + (m.actualBoundingBoxDescent ?? size * 0.2)
  )
  const lineWidths = lineMetrics.map(m => m.width)
  const blockH = lineHeights.reduce((s, h) => s + h, 0) + lineSpacing * (lines.length - 1)
  const blockW = Math.max(...lineWidths, 1)
  const strokeW = el.outline ? Math.max(1, size / 12) : 0
  const pad = strokeW + 2
  return { size, fontSpec, lines, lineMetrics, lineHeights, lineWidths, lineSpacing, blockW, blockH, strokeW, pad }
}

// Space the text block takes on the label after rotation: across the label
// width and along its length. withStroke = false leaves out the outline,
// which may run into the margin (it's white on white there).
function rotatedSpan(layout: TextLayout, rotateText: number, withStroke = true): { across: number; along: number } {
  const pad = withStroke ? layout.pad : layout.pad - layout.strokeW
  const tw = layout.blockW + pad * 2
  const th = layout.blockH + pad * 2
  const rad = (((rotateText % 360) + 360) % 360) * Math.PI / 180
  const cos = Math.abs(Math.cos(rad))
  const sin = Math.abs(Math.sin(rad))
  return { across: tw * cos + th * sin, along: tw * sin + th * cos }
}

// Font size at which the letters span the label width (minus the 10 px
// margin the positioning keeps on each side; the outline may extend into
// it). On a fixed-length label they also have to fit the length; an endless
// label grows instead (maxAlong = Infinity).
const FIT_MAX_SIZE = 3000
async function fitTextSize(el: TextElement, canvasWidth: number, maxAlong: number): Promise<number> {
  const ctx = document.createElement('canvas').getContext('2d')!
  const fit = (size: number): number => {
    const span = rotatedSpan(layoutText(ctx, el, size, Infinity), el.rotateText, false)
    const scale = Math.min((canvasWidth - 20) / span.across, (maxAlong - 20) / span.along)
    return size * scale
  }
  const ref = 100
  await loadTextFont(el.fontName, el.fontName ? `${ref}px "${el.fontName}"` : `${ref}px sans-serif`)
  // Line spacing and outline width aren't quite proportional to the size,
  // so refine once from the first estimate.
  let size = fit(ref)
  size = fit(Math.max(5, Math.min(FIT_MAX_SIZE, size)))
  return Math.floor(Math.max(5, Math.min(FIT_MAX_SIZE, size)))
}

async function textLayoutFor(
  ctx: CanvasRenderingContext2D,
  el: TextElement,
  canvasWidth: number,
  maxAlong: number,
  growable: boolean,
): Promise<TextLayout> {
  const size = el.fitWidth ? await fitTextSize(el, canvasWidth, maxAlong) : Math.max(5, el.textSize)
  const fontSpec = el.fontName ? `${size}px "${el.fontName}"` : `${size}px sans-serif`
  await loadTextFont(el.fontName, fontSpec)
  const maxWidth = el.fitWidth ? Infinity : textWrapWidth(canvasWidth, el.rotateText, size * 1.2, growable)
  return layoutText(ctx, el, size, maxWidth)
}

async function drawTextOverlay(
  ctx: CanvasRenderingContext2D,
  el: TextElement,
  region: { top: number; height: number } | null = null,
  growable = false,
): Promise<void> {
  const { text, hAlign, vAlign, textOffsetX, textOffsetY, rotateText, blackText, outline } = el
  if (!text.trim()) return

  const maxAlong = growable ? Infinity : (region?.height ?? ctx.canvas.height)
  const { size, fontSpec, lines, lineMetrics, lineHeights, lineWidths, lineSpacing, blockW, blockH, strokeW, pad } =
    await textLayoutFor(ctx, el, ctx.canvas.width, maxAlong, growable)

  // Render into a tight off-screen canvas so we can rotate it
  const textCanvas = document.createElement('canvas')
  textCanvas.width = blockW + pad * 2
  textCanvas.height = blockH + pad * 2
  const tc = textCanvas.getContext('2d')!
  tc.font = fontSpec
  tc.fillStyle = blackText ? '#000000' : '#ffffff'
  if (outline) {
    tc.strokeStyle = blackText ? '#ffffff' : '#000000'
    tc.lineWidth = strokeW * 2
    tc.lineJoin = 'round'
  }

  let y = pad
  for (let i = 0; i < lines.length; i++) {
    const lw = lineWidths[i]
    let x: number
    if (hAlign === 'Left') x = pad
    else if (hAlign === 'Right') x = pad + blockW - lw
    else x = pad + (blockW - lw) / 2
    // Draw baseline-aligned
    const baseline = y + lineHeights[i] - (lineMetrics[i].actualBoundingBoxDescent ?? size * 0.2)
    if (outline) tc.strokeText(lines[i], x, baseline)
    tc.fillText(lines[i], x, baseline)
    y += lineHeights[i] + lineSpacing
  }

  // Rotate if needed
  let rotated: HTMLCanvasElement | OffscreenCanvas = textCanvas
  const angle = (rotateText % 360 + 360) % 360
  if (angle !== 0) {
    const rad = (angle * Math.PI) / 180
    const cos = Math.abs(Math.cos(rad))
    const sin = Math.abs(Math.sin(rad))
    const rw = Math.round(textCanvas.width * cos + textCanvas.height * sin)
    const rh = Math.round(textCanvas.width * sin + textCanvas.height * cos)
    const rc = new OffscreenCanvas(rw, rh)
    const rx = rc.getContext('2d')!
    rx.translate(rw / 2, rh / 2)
    rx.rotate(rad)
    rx.drawImage(textCanvas, -textCanvas.width / 2, -textCanvas.height / 2)
    rotated = rc
  }

  const rw = rotated.width
  const rh = rotated.height

  // Position on main canvas
  let baseX: number, baseY: number
  if (hAlign === 'Left') baseX = 10
  else if (hAlign === 'Right') baseX = ctx.canvas.width - rw - 10
  else baseX = (ctx.canvas.width - rw) / 2

  const rTop = region?.top ?? 0
  const rHeight = region?.height ?? ctx.canvas.height
  if (vAlign === 'Top') baseY = rTop + 10
  else if (vAlign === 'Bottom') baseY = rTop + rHeight - rh - 10
  else baseY = rTop + (rHeight - rh) / 2

  ctx.drawImage(rotated as HTMLCanvasElement, baseX + textOffsetX, baseY + textOffsetY)
}

// ── Step 5: Barcode overlay ──────────────────────────────────────────────────

export function generateBarcodeCanvas(
  data: string,
  type: 'QR' | 'Code128' | 'Aztec' | 'DataMatrix',
): HTMLCanvasElement {
  const typeMap: Record<string, string> = {
    QR: 'qrcode',
    Code128: 'code128',
    Aztec: 'azteccode',
    DataMatrix: 'datamatrix',
  }
  const canvas = document.createElement('canvas')
  bwipjs.toCanvas(canvas, {
    bcid: typeMap[type] || 'qrcode',
    text: data,
    scale: 3,
  })
  return canvas
}

// Builds the final barcode sprite (scaled, labelled, rotated, padded).
async function buildBarcodeSprite(
  canvasWidth: number,
  state: AppState,
): Promise<OffscreenCanvas | null> {
  const { barcodeCanvas, barcodeSize,
    barcodeRotate, barcodeLabel, barcodeData, fontName } = state
  if (!barcodeCanvas) return null

  const size = Math.max(1, barcodeSize)
  let sw = barcodeCanvas.width * size
  let sh = barcodeCanvas.height * size

  // Scale
  let scaled: OffscreenCanvas | HTMLCanvasElement = new OffscreenCanvas(sw, sh)
  const sc = (scaled as OffscreenCanvas).getContext('2d') as OffscreenCanvasRenderingContext2D
  sc.imageSmoothingEnabled = false
  sc.drawImage(barcodeCanvas, 0, 0, sw, sh)

  // Label: a single line of barcode-data text above the barcode, sized to
  // fit the label's pixel width, then folded into `scaled` as one unit so
  // the rest of this function (rotate/pad/align) treats it as the barcode.
  if (barcodeLabel && barcodeData.trim()) {
    const fontFamily = fontName ? `"${fontName}"` : 'sans-serif'
    const loadPromise = fontLoadPromises.get(fontName)
    if (loadPromise) await loadPromise
    const margin = 10
    const maxWidth = Math.max(20, canvasWidth - margin * 2)

    const measure = document.createElement('canvas').getContext('2d')!
    const text = barcodeData.trim()
    const fontSize = fitSingleLineFontSize(measure, text, fontFamily, maxWidth)
    const fontSpec = `${fontSize}px ${fontFamily}`
    await document.fonts.load(fontSpec).catch(() => {})
    measure.font = fontSpec
    const metrics = measure.measureText(text)
    const textW = Math.max(1, metrics.width)
    const ascent = metrics.actualBoundingBoxAscent ?? fontSize
    const descent = metrics.actualBoundingBoxDescent ?? fontSize * 0.2
    const textH = ascent + descent
    const pad = 4

    const labelCanvas = document.createElement('canvas')
    labelCanvas.width = textW + pad * 2
    labelCanvas.height = textH + pad * 2
    const lc = labelCanvas.getContext('2d')!
    lc.font = fontSpec
    lc.fillStyle = '#000000'
    lc.fillText(text, pad, pad + ascent)

    const gap = 8
    const compW = Math.max(scaled.width, labelCanvas.width)
    const compH = labelCanvas.height + gap + scaled.height
    const composite = new OffscreenCanvas(compW, compH)
    const cc = composite.getContext('2d')!
    cc.fillStyle = '#ffffff'
    cc.fillRect(0, 0, compW, compH)
    cc.drawImage(labelCanvas, (compW - labelCanvas.width) / 2, 0)
    cc.drawImage(scaled, (compW - scaled.width) / 2, labelCanvas.height + gap)

    scaled = composite
    sw = compW
    sh = compH
  }

  // Rotate
  const angle = (barcodeRotate % 360 + 360) % 360
  let rotated: OffscreenCanvas | HTMLCanvasElement = scaled
  if (angle !== 0) {
    const rad = (angle * Math.PI) / 180
    const cos = Math.abs(Math.cos(rad))
    const sin = Math.abs(Math.sin(rad))
    const rw = Math.round(sw * cos + sh * sin)
    const rh = Math.round(sw * sin + sh * cos)
    const rc = new OffscreenCanvas(rw, rh)
    const rx = rc.getContext('2d') as OffscreenCanvasRenderingContext2D
    rx.fillStyle = '#ffffff'
    rx.fillRect(0, 0, rw, rh)
    rx.translate(rw / 2, rh / 2)
    rx.rotate(rad)
    rx.drawImage(scaled, -sw / 2, -sh / 2)
    rotated = rc
  }

  // Padding
  const padding = Math.max(4, size * 4)
  const padded = new OffscreenCanvas(rotated.width + padding * 2, rotated.height + padding * 2)
  const pc = padded.getContext('2d') as OffscreenCanvasRenderingContext2D
  pc.fillStyle = '#ffffff'
  pc.fillRect(0, 0, padded.width, padded.height)
  pc.drawImage(rotated as unknown as HTMLCanvasElement, padding, padding)

  return padded
}

async function drawBarcodeOverlay(
  ctx: CanvasRenderingContext2D,
  state: AppState,
  region: { top: number; height: number } | null = null,
): Promise<void> {
  const { barcodeOffsetX, barcodeOffsetY, barcodeHAlign, barcodeVAlign } = state
  const padded = await buildBarcodeSprite(ctx.canvas.width, state)
  if (!padded) return

  const pw = padded.width
  const ph = padded.height

  let baseX: number
  if (barcodeHAlign === 'Left') baseX = 10
  else if (barcodeHAlign === 'Right') baseX = ctx.canvas.width - pw - 10
  else baseX = (ctx.canvas.width - pw) / 2

  let baseY: number
  const rTop = region?.top ?? 0
  const rHeight = region?.height ?? ctx.canvas.height
  if (barcodeVAlign === 'Top') baseY = rTop + 10
  else if (barcodeVAlign === 'Bottom') baseY = rTop + rHeight - ph - 10
  else baseY = rTop + (rHeight - ph) / 2

  ctx.drawImage(padded as unknown as HTMLCanvasElement, baseX + barcodeOffsetX, baseY + barcodeOffsetY)
}

// ── Step 6: Circular mask ────────────────────────────────────────────────────

function applyCircularMask(ctx: CanvasRenderingContext2D): void {
  const { width, height } = ctx.canvas
  const d = Math.min(width, height)
  const cx = width / 2, cy = height / 2

  // Save current pixels
  const data = ctx.getImageData(0, 0, width, height)
  ctx.clearRect(0, 0, width, height)

  // Draw white background
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)

  // Clip to circle and redraw
  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, d / 2, 0, Math.PI * 2)
  ctx.clip()
  ctx.putImageData(data, 0, 0)
  ctx.restore()
}

// ── Text dimension measurement for endless labels ────────────────────────────

async function measureTextDimensions(
  el: TextElement,
  canvasWidth: number,
): Promise<{ w: number; h: number }> {
  const tmpCanvas = document.createElement('canvas')
  tmpCanvas.width = canvasWidth
  tmpCanvas.height = 1
  const ctx = tmpCanvas.getContext('2d')!
  const layout = await textLayoutFor(ctx, el, canvasWidth, Infinity, true)
  const angle = (el.rotateText % 360 + 360) % 360
  if (angle === 0) return { w: layout.blockW + layout.pad * 2, h: layout.blockH + layout.pad * 2 }
  const span = rotatedSpan(layout, el.rotateText)
  return { w: Math.round(span.across), h: Math.round(span.along) }
}

// ── Main render function ─────────────────────────────────────────────────────

export async function renderLabel(
  state: AppState,
  printer: PrinterInfo,
  opts: { preview?: boolean } = {},
): Promise<HTMLCanvasElement> {
  // Floyd–Steinberg dithering only reads right at native/print resolution --
  // downscaled for on-screen display (nearest-neighbor, to keep the pattern
  // crisp rather than blurred), it aliases into ugly moire noise that makes
  // the on-screen preview look far worse than the actual print. Callers that
  // just want something to look at (the live preview canvas) pass
  // `{ preview: true }` to get a plain grayscale image instead of a hard
  // dither; the real print/download path leaves this unset, so it renders
  // pixel-for-pixel what actually gets sent to the printer.
  const preview = opts.preview ?? false
  const dither = !preview && state.ditherPreview
  // Load source image (if any)
  let srcImg: HTMLImageElement | null = null
  if (state.sourceImageURL) {
    try { srcImg = await loadImage(state.sourceImageURL) } catch { /* ignore */ }
  }

  // Pre-rotate if needed
  let drawSrc: CanvasImageSource | null = srcImg
  let drawSrcW = srcImg?.naturalWidth
  let drawSrcH = srcImg?.naturalHeight
  if (srcImg && state.rotateImageAngle) {
    const rotated = rotateSourceImage(srcImg, state.rotateImageAngle)
    drawSrc = rotated.src
    drawSrcW = rotated.srcW
    drawSrcH = rotated.srcH
  }

  let { w, h } = labelDimensions(
    printer,
    drawSrcW,
    drawSrcH,
  )

  // For endless labels with no source image, grow the canvas to fit any text
  // elements -- stack each non-empty element's measured height with a small
  // gap between them. With a source image, text overlays the image instead,
  // so the image-derived height is left untouched.
  const growable = printer.label.length === 0 && !srcImg
  let textRegion: { top: number; height: number } | null = null
  let barcodeRegion: { top: number; height: number } | null = null
  const nonEmptyTextElements = state.textElements.filter(t => t.text.trim())
  if (printer.label.length === 0 && nonEmptyTextElements.length > 0 && !srcImg) {
    const gap = 10
    let stackedH = 0
    for (const t of nonEmptyTextElements) {
      const textDims = await measureTextDimensions(t, w)
      stackedH += textDims.h
    }
    stackedH += gap * (nonEmptyTextElements.length - 1)
    h = stackedH + 20  // 10 px margin top and bottom
    // The barcode goes in its own region below the text, otherwise it gets
    // cropped or hides the text when both are centered.
    const sprite = await buildBarcodeSprite(w, state)
    if (sprite) {
      textRegion = { top: 0, height: h }
      barcodeRegion = { top: h, height: sprite.height + 20 }
      h += sprite.height + 20
    }
  }

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!

  // White background
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, w, h)

  // Draw source image
  if (drawSrc && drawSrcW && drawSrcH) {
    drawSourceImage(ctx, drawSrc, drawSrcW, drawSrcH, w, h, state.cropImage, state.imgOffsetX, state.imgOffsetY)
  }

  // Apply pixel-level adjustments
  const imgData = ctx.getImageData(0, 0, w, h)
  const { data } = imgData

  if (state.comicFilter) {
    applyLevels(data, 0, 255, state.contrast)   // contrast only before comic
    comicFilter(data, w, h, state.blackPoint)
    if (dither) {
      floydSteinbergDither(data, w, h)
    }
  } else {
    applyLevels(data, state.blackPoint, state.whitePoint, state.contrast)
    if (dither) {
      floydSteinbergDither(data, w, h)
    } else if (preview && state.ditherPreview) {
      toGrayscale(data, w, h)
    }
  }
  ctx.putImageData(imgData, 0, 0)

  // Text overlays
  for (const t of state.textElements) {
    if (t.text.trim()) {
      await drawTextOverlay(ctx, t, textRegion, growable)
    }
  }

  // Barcode overlay
  if (state.barcodeCanvas) {
    await drawBarcodeOverlay(ctx, state, barcodeRegion)
  }

  // Circular mask for round labels
  if (printer.label.isRound) {
    applyCircularMask(ctx)
  }

  return canvas
}
