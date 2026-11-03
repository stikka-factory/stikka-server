/**
 * ui.ts — Builds and wires the entire Gostikka UI.
 *
 * No external framework — plain DOM manipulation with TypeScript.
 */

import type { AppState, FontInfo, PrinterInfo, PrintStats, TextElement } from './types'
import { makeTextElement } from './types'
import { renderLabel, generateBarcodeCanvas, loadAllFonts, loadFont } from './editor'
import { renderPDFPageAsDataURL } from './pdf'
import { saveCustomFont, saveTheme, applyTheme, type Theme } from './static-config'
import * as api from './mqtt-api'
import { isSerialSupported } from './serial-printer'
import { isQzAvailable, connectQz, listQzPrinters } from './qz-printer'
import { marked } from 'marked'

// ── State ────────────────────────────────────────────────────────────────────

let state: AppState

// Lowercase, dashes instead of anything else — used to match a printer name
// against the `#<slug>` URL fragment regardless of exact casing/punctuation.
function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

// ── Debounced preview update ─────────────────────────────────────────────────

let previewTimer: number | null = null
let previewCanvas: HTMLCanvasElement | null = null
let previewRendering = false

function schedulePreview(): void {
  if (previewTimer !== null) clearTimeout(previewTimer)
  previewTimer = window.setTimeout(() => updatePreview(), 300)
}

async function updatePreview(): Promise<void> {
  if (!previewCanvas) return
  const printer = state.printers[state.selectedPrinterIndex]
  if (!printer) {
    const ctx = previewCanvas.getContext('2d')!
    ctx.clearRect(0, 0, previewCanvas.width, previewCanvas.height)
    return
  }

  if (previewRendering) return
  previewRendering = true
  try {
    // Render the on-screen preview as plain grayscale instead of the actual
    // dithered print pattern -- a dither is a print-resolution pattern that
    // aliases badly once the browser scales it down to fit the preview box,
    // making the preview look worse than the actual print. Print/Download
    // still render pixel-for-pixel what gets sent to the printer (see those
    // handlers below).
    const rendered = await renderLabel(state, printer, { preview: true })
    if (previewCanvas) {
      previewCanvas.width = rendered.width
      previewCanvas.height = rendered.height
      previewCanvas.getContext('2d')!.drawImage(rendered, 0, 0)
    }
  } catch (e) {
    console.error('Preview render error:', e)
  } finally {
    previewRendering = false
  }
}

// ── Utility DOM builders ──────────────────────────────────────────────────────

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Partial<HTMLElementTagNameMap[K]> & { [k: string]: unknown } = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') (e as HTMLElement).className = v as string
    else if (k === 'style') Object.assign((e as HTMLElement).style, v)
    else (e as HTMLElement).setAttribute(k, String(v))
  }
  for (const c of children) {
    e.append(typeof c === 'string' ? document.createTextNode(c) : c)
  }
  return e
}

function slider(
  label: string,
  min: number, max: number, step: number, value: number,
  onChange: (v: number) => void,
): HTMLElement {
  const id = 'slider-' + Math.random().toString(36).slice(2)
  const valDisplay = el('span', { class: 'slider-value' }, String(value))
  const input = el('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value), id })
  input.addEventListener('input', () => {
    const v = parseFloat(input.value)
    valDisplay.textContent = String(v)
    onChange(v)
  })
  const row = el('div', { class: 'slider-row' },
    el('label', { for: id, class: 'slider-label' }, label),
    input,
    valDisplay,
  )
  return row
}

function resetSlider(row: HTMLElement, value: number): void {
  const input = row.querySelector('input') as HTMLInputElement | null
  const display = row.querySelector('.slider-value') as HTMLElement | null
  if (input) input.value = String(value)
  if (display) display.textContent = String(value)
}

function toggle(label: string, value: boolean, onChange: (v: boolean) => void): HTMLElement {
  const id = 'toggle-' + Math.random().toString(36).slice(2)
  const input = el('input', { type: 'checkbox', id })
  if (value) input.setAttribute('checked', '')
  input.addEventListener('change', () => onChange((input as HTMLInputElement).checked))
  return el('label', { class: 'toggle', for: id }, input, el('span', { class: 'toggle-text' }, label))
}

function select<T extends string>(
  label: string,
  options: T[],
  value: T,
  onChange: (v: T) => void,
): HTMLElement {
  const sel = el('select')
  for (const opt of options) {
    const o = el('option', { value: opt }, opt)
    if (opt === value) o.setAttribute('selected', '')
    sel.append(o)
  }
  sel.addEventListener('change', () => onChange((sel as HTMLSelectElement).value as T))
  return el('div', { class: 'select-row' },
    el('label', {}, label),
    sel,
  )
}

function section(title: string, ...children: HTMLElement[]): HTMLDetailsElement {
  const details = el('details')
  details.setAttribute('open', '')
  details.append(el('summary', { class: 'section-title' }, title), ...children)
  return details
}

function btn(label: string, cls: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', { class: cls }, label)
  b.addEventListener('click', onClick)
  return b
}

// ── Image source management ──────────────────────────────────────────────────

function revokeSource(): void {
  if (state.sourceImageURL) {
    URL.revokeObjectURL(state.sourceImageURL)
    state.sourceImageURL = null
  }
}

async function loadRandomImage(kind: 'cat' | 'dog' | 'dino'): Promise<void> {
  revokeSource()
  try {
    const url = await api.fetchRandomImage(kind)
    state.sourceImageURL = url
    state.imageSourceKind = kind
    schedulePreview()
  } catch (e) {
    alert('Failed to load image: ' + e)
  }
}

async function handleFileUpload(file: File): Promise<void> {
  revokeSource()
  try {
    if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
      state.sourceImageURL = await renderPDFPageAsDataURL(file)
    } else {
      state.sourceImageURL = URL.createObjectURL(file)
    }
    state.imageSourceKind = 'upload'
    schedulePreview()
  } catch (e) {
    alert('Could not load upload: ' + (e instanceof Error ? e.message : String(e)))
  }
}

// ── Webcam dialog ─────────────────────────────────────────────────────────────

function buildWebcamDialog(onCapture: (dataURL: string) => void): { dialog: HTMLDialogElement; open: () => void } {
  const video = document.createElement('video')
  video.className = 'webcam-video'
  video.autoplay = true
  video.playsInline = true
  video.muted = true
  const countdownEl = el('div', { class: 'countdown hidden' })
  const captureBtn = btn('Capture', 'btn btn-brand', () => doCapture())
  const cancelBtn = btn('Cancel', 'btn btn-outline', () => {
    stopStream()
    dialog.close()
  })
  const cameraSelect = el('select', { class: 'hidden' })

  const dialog = el('dialog', { class: 'webcam-dialog' },
    el('div', { class: 'webcam-content' },
      el('h3', {}, 'Take a Photo'),
      video,
      countdownEl,
      cameraSelect,
      el('div', { class: 'webcam-actions' }, cancelBtn, captureBtn),
    ),
  )

  let stream: MediaStream | null = null

  function stopStream(): void {
    stream?.getTracks().forEach(t => t.stop())
    stream = null
  }

  async function startStream(deviceId?: string): Promise<void> {
    stopStream()
    const constraints: MediaStreamConstraints = {
      video: deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } },
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints)
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({ video: true })
    }
    ;(video as HTMLVideoElement).srcObject = stream

    const devices = await navigator.mediaDevices.enumerateDevices()
    const cameras = devices.filter(d => d.kind === 'videoinput')
    cameraSelect.innerHTML = ''
    cameras.forEach((c, i) => {
      const o = el('option', { value: c.deviceId }, c.label || `Camera ${i + 1}`)
      cameraSelect.append(o)
    })
    if (cameras.length > 1) cameraSelect.classList.remove('hidden')
    else cameraSelect.classList.add('hidden')
  }

  cameraSelect.addEventListener('change', () => startStream((cameraSelect as HTMLSelectElement).value))

  async function doCapture(): Promise<void> {
    captureBtn.disabled = true
    countdownEl.classList.remove('hidden')
    for (const n of [3, 2, 1]) {
      countdownEl.textContent = String(n)
      await new Promise(r => setTimeout(r, 1000))
    }
    countdownEl.classList.add('hidden')

    const v = video as HTMLVideoElement
    if (!v.videoWidth) {
      alert('No webcam frame available yet. Try again.')
      captureBtn.disabled = false
      return
    }
    const canvas = document.createElement('canvas')
    canvas.width = v.videoWidth
    canvas.height = v.videoHeight
    canvas.getContext('2d')!.drawImage(v, 0, 0)
    const dataURL = canvas.toDataURL('image/png')
    stopStream()
    dialog.close()
    onCapture(dataURL)
    captureBtn.disabled = false
  }

  function open(): void {
    if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
      alert('Camera access requires HTTPS.')
      return
    }
    dialog.showModal()
    startStream().catch(e => {
      dialog.close()
      alert('Could not access webcam: ' + e.message)
    })
  }

  document.body.append(dialog)
  return { dialog, open }
}

// ── ZPL preview dialog removed — preview is now inline ──────────────────────

// ── Build Image Controls panel ───────────────────────────────────────────────

function buildImageControls(webcam: { open: () => void }): HTMLElement {
  return section('Image Options',
    el('div', { class: 'btn-grid' },
      btn('Get Cat', 'btn btn-small', () => loadRandomImage('cat')),
      btn('Get Dog', 'btn btn-small', () => loadRandomImage('dog')),
      btn('Webcam', 'btn btn-small', () => webcam.open()),
      btn('Clear', 'btn btn-small btn-danger', () => {
        revokeSource()
        state.imageSourceKind = 'none'
        schedulePreview()
      }),
    ),
    el('div', { class: 'toggle-row' },
      toggle('Crop', state.cropImage, v => { state.cropImage = v; schedulePreview() }),
      toggle('Comic', state.comicFilter, v => { state.comicFilter = v; schedulePreview() }),
      toggle('Dither', state.ditherPreview, v => { state.ditherPreview = v; schedulePreview() }),
    ),
    slider('Black', 0, 255, 1, state.blackPoint, v => { state.blackPoint = v; schedulePreview() }),
    slider('White', 0, 255, 1, state.whitePoint, v => { state.whitePoint = v; schedulePreview() }),
    slider('Contrast', 0.3, 3.0, 0.1, state.contrast, v => { state.contrast = v; schedulePreview() }),
    ...(() => {
      const xOff = slider('X-Offset', -200, 200, 1, state.imgOffsetX, v => { state.imgOffsetX = v; schedulePreview() })
      const yOff = slider('Y-Offset', -200, 200, 1, state.imgOffsetY, v => { state.imgOffsetY = v; schedulePreview() })
      const rot = select('Rotate Image', ['0', '90', '180', '270'] as const, String(state.rotateImageAngle) as '0', v => {
        state.rotateImageAngle = parseInt(v)
        state.imgOffsetX = 0; state.imgOffsetY = 0
        resetSlider(xOff, 0); resetSlider(yOff, 0)
        schedulePreview()
      })
      return [rot, xOff, yOff] as HTMLElement[]
    })(),
  )
}

// Font upload — not password-gated; any visitor can add a font for use in
// the Text Overlay picker. Uploads are shared globally via Supabase Storage
// + a fonts table (see publishFont() in mqtt-api.ts), not just kept in this
// browser.
function buildFontsTab(): HTMLElement {
  const root = el('div', { class: 'tab-content' })
  const statusEl = el('div', { class: 'status-msg hidden' })

  const showStatus = (msg: string, ok: boolean): void => {
    statusEl.textContent = msg
    statusEl.className = 'status-msg ' + (ok ? 'status-ok' : 'status-err')
    statusEl.classList.remove('hidden')
  }

  const fontFileInput = el('input', { type: 'file', accept: '.ttf,.otf,.woff,.woff2', class: 'hidden', id: 'font-upload-input' })
  fontFileInput.addEventListener('change', () => {
    const f = (fontFileInput as HTMLInputElement).files?.[0]
    if (f) void handleFontUpload(f)
    ;(fontFileInput as HTMLInputElement).value = ''
  })
  const fontUploadZone = el('label', { for: 'font-upload-input', class: 'upload-zone' },
    fontFileInput,
    el('span', {}, 'Click or drop a .ttf / .otf / .woff / .woff2 font'),
  )
  fontUploadZone.addEventListener('dragover', e => { e.preventDefault(); fontUploadZone.classList.add('drag-over') })
  fontUploadZone.addEventListener('dragleave', () => fontUploadZone.classList.remove('drag-over'))
  fontUploadZone.addEventListener('drop', e => {
    e.preventDefault()
    fontUploadZone.classList.remove('drag-over')
    const f = (e as DragEvent).dataTransfer?.files[0]
    if (f) void handleFontUpload(f)
  })

  async function handleFontUpload(file: File): Promise<void> {
    const name = file.name.replace(/\.[^.]+$/, '').trim()
    if (!name) { showStatus('Font upload failed: could not determine a font name.', false); return }
    try {
      // Load a local data: URL immediately so the font is usable in this
      // browser right away, without waiting on the Supabase round trip.
      const dataURL = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result as string)
        reader.onerror = () => reject(reader.error ?? new Error('Could not read file.'))
        reader.readAsDataURL(file)
      })
      const localFont: FontInfo = { name, path: dataURL }
      await loadFont(localFont)
      state.fonts = [...state.fonts.filter(f => f.name !== name), localFont]

      try {
        const sharedFont = await api.publishFont(name, file)
        state.fonts = [...state.fonts.filter(f => f.name !== name), sharedFont]
        saveCustomFont(sharedFont)
        showStatus(`Font "${name}" uploaded and shared. Pick it from the Font dropdown on the Label tab.`, true)
      } catch (e) {
        // Still usable locally (loaded above + cached), just not shared to other browsers yet.
        saveCustomFont(localFont)
        showStatus(`Font "${name}" uploaded locally, but could not be shared (Supabase: ${e instanceof Error ? e.message : String(e)}).`, false)
      }
    } catch (e) {
      showStatus('Font upload failed: ' + (e instanceof Error ? e.message : String(e)), false)
    }
  }

  root.append(section('Fonts', fontUploadZone), statusEl)
  return root
}

// ── Build Text Controls panel ────────────────────────────────────────────────

function buildFontPicker(initial: string, onChange: (name: string) => void): HTMLElement {
  let current = initial || '(default)'

  const labelEl = el('span', { class: 'font-picker-label' })
  const listEl  = el('div',  { class: 'font-picker-list hidden' })
  const root    = el('div',  { class: 'font-picker' }, labelEl, listEl)

  // Recomputed on every open so fonts uploaded via the Settings tab
  // (which mutate state.fonts after this picker is first built) show up
  // without needing to rebuild the whole panel.
  function getFonts(): FontInfo[] {
    const fonts = [{ name: '(default)', path: '' }, ...state.fonts]
    if (!fonts.some(f => f.name === '5x5Tami')) {
      fonts.push({ name: '5x5Tami', path: 'builtin' })
    }
    return fonts
  }

  function updateLabel(): void {
    labelEl.textContent = current
    const f = getFonts().find(f => f.name === current)
    ;(labelEl as HTMLElement).style.fontFamily = (f && f.path) ? `"${current}", sans-serif` : ''
  }

  function renderList(): void {
    listEl.innerHTML = ''
    getFonts().forEach(f => {
      const item = el('div', { class: 'font-picker-item' }, f.name)
      ;(item as HTMLElement).style.fontFamily = f.path ? `"${f.name}", sans-serif` : ''
      if (f.name === current) item.classList.add('selected')
      item.addEventListener('mousedown', e => {
        e.preventDefault()
        current = f.name
        listEl.querySelectorAll('.font-picker-item').forEach(i => i.classList.remove('selected'))
        item.classList.add('selected')
        updateLabel()
        close()
        onChange(f.name === '(default)' ? '' : f.name)
      })
      listEl.append(item)
    })
  }

  function close(): void { listEl.classList.add('hidden') }
  function open(): void  { renderList(); listEl.classList.remove('hidden'); listEl.scrollTop = 0 }

  labelEl.addEventListener('click', () => listEl.classList.contains('hidden') ? open() : close())
  document.addEventListener('click', e => { if (!root.contains(e.target as Node)) close() })

  updateLabel()
  return root
}

function textElementFields(t: TextElement, isFirst: boolean, renderList: () => void): HTMLElement {
  const fontPicker = buildFontPicker(t.fontName, name => {
    t.fontName = name
    schedulePreview()
  })

  const textArea = el('textarea', { class: 'text-input', placeholder: 'Label text…' })
  ;(textArea as HTMLTextAreaElement).rows = 3
  ;(textArea as HTMLTextAreaElement).value = t.text
  textArea.addEventListener('input', () => {
    t.text = (textArea as HTMLTextAreaElement).value
    schedulePreview()
    if (!isFirst && t.text.trim() === '') {
      state.textElements = state.textElements.filter(o => o !== t)
      renderList()
    }
  })

  return el('div', { class: 'text-element' },
    textArea,
    el('div', { class: 'select-row' }, el('label', {}, 'Font'), fontPicker),
    slider('Size', 8, 200, 1, t.textSize, v => { t.textSize = v; schedulePreview() }),
    ...(() => {
      const xOff = slider('X-Offset', -500, 500, 1, t.textOffsetX, v => { t.textOffsetX = v; schedulePreview() })
      const yOff = slider('Y-Offset', -500, 500, 1, t.textOffsetY, v => { t.textOffsetY = v; schedulePreview() })
      const rot = slider('Rotate', -180, 180, 15, t.rotateText, v => { t.rotateText = v; schedulePreview() })
      const hAlign = select('H-Align', ['Left', 'Center', 'Right'] as const, t.hAlign, v => {
        t.hAlign = v; t.textOffsetX = 0; t.rotateText = 0
        resetSlider(xOff, 0); resetSlider(rot, 0); schedulePreview()
      })
      const vAlign = select('V-Align', ['Top', 'Center', 'Bottom'] as const, t.vAlign, v => {
        t.vAlign = v; t.textOffsetY = 0; t.rotateText = 0
        resetSlider(yOff, 0); resetSlider(rot, 0); schedulePreview()
      })
      return [hAlign, vAlign, xOff, yOff, rot] as HTMLElement[]
    })(),
    el('div', { class: 'toggle-row' },
      toggle('Black Text', t.blackText, v => { t.blackText = v; schedulePreview() }),
      toggle('Outline', t.outline, v => { t.outline = v; schedulePreview() }),
    ),
  )
}

function buildTextOverlaySection(): HTMLElement {
  const listEl = el('div', { class: 'text-elements-list' })

  function renderList(): void {
    listEl.innerHTML = ''
    state.textElements.forEach((t, i) => listEl.append(textElementFields(t, i === 0, renderList)))
  }
  renderList()

  const addBtn = btn('Add Text', 'btn btn-outline', () => {
    state.textElements.push(makeTextElement(state.fontName))
    renderList()
  })

  return section('Text Overlay', listEl, addBtn)
}

// ── Build Barcode Controls panel ─────────────────────────────────────────────

function buildBarcodeControls(): HTMLElement {
  const dataInput = el('input', { type: 'text', class: 'text-input', placeholder: 'Barcode data…' })
  ;(dataInput as HTMLInputElement).value = state.barcodeData
  dataInput.addEventListener('input', () => { state.barcodeData = (dataInput as HTMLInputElement).value })

  const generateBtn = btn('Generate Barcode', 'btn btn-primary', () => {
    const data = state.barcodeData.trim()
    if (!data) { alert('Enter barcode data first.'); return }
    try {
      state.barcodeCanvas = generateBarcodeCanvas(data, state.barcodeType)
      schedulePreview()
    } catch (e) {
      alert('Barcode error: ' + e)
    }
  })

  const clearBtn = btn('Clear Barcode', 'btn btn-outline', () => { state.barcodeCanvas = null; schedulePreview() })

  const fontPicker = buildFontPicker(state.fontName, name => {
    state.fontName = name
    schedulePreview()
  })

  return section('Barcode',
    dataInput,
    select('Type', ['QR', 'Code128', 'Aztec', 'DataMatrix'] as const, state.barcodeType, v => { state.barcodeType = v }),
    slider('Size', 1, 10, 1, state.barcodeSize, v => { state.barcodeSize = v }),
    el('div', { class: 'select-row' }, el('label', {}, 'Label Font'), fontPicker),
    el('div', { class: 'toggle-row' },
      toggle('Barcode Label', state.barcodeLabel, v => { state.barcodeLabel = v; schedulePreview() }),
    ),
    ...(() => {
      const xOff = slider('X-Offset', -500, 500, 1, state.barcodeOffsetX, v => { state.barcodeOffsetX = v; schedulePreview() })
      const yOff = slider('Y-Offset', -500, 500, 1, state.barcodeOffsetY, v => { state.barcodeOffsetY = v; schedulePreview() })
      const hAlign = select('H-Align', ['Left', 'Center', 'Right'] as const, state.barcodeHAlign, v => {
        state.barcodeHAlign = v; state.barcodeOffsetX = 0
        resetSlider(xOff, 0); schedulePreview()
      })
      const vAlign = select('V-Align', ['Top', 'Center', 'Bottom'] as const, state.barcodeVAlign, v => {
        state.barcodeVAlign = v; state.barcodeOffsetY = 0
        resetSlider(yOff, 0); schedulePreview()
      })
      return [hAlign, vAlign, xOff, yOff] as HTMLElement[]
    })(),
    select('Rotate', ['0', '90', '180', '270'] as const, String(state.barcodeRotate) as '0', v => { state.barcodeRotate = parseInt(v); schedulePreview() }),
    el('div', { class: 'btn-row' }, generateBtn, clearBtn),
  )
}

// ── Build Raw ZPL tab ────────────────────────────────────────────────────────

function buildZPLTab(): HTMLElement {
  const isZplCompatible = (type: string): boolean => {
    const t = type.toLowerCase()
    return t === 'zpl' || t === 'zebra'
  }

  let zplPrinters = state.printers.filter(p => isZplCompatible(p.type))
  let selectedZPLIndex = zplPrinters.length > 0 ? zplPrinters[0].index : -1

  // Printer selector (ZPL-only)
  const printerSel = el('select', { class: 'printer-select' })
  const renderZPLPrinterOptions = (): void => {
    printerSel.innerHTML = ''
    if (!zplPrinters.length) {
      printerSel.append(el('option', { value: '-1' }, '(no ZPL printers configured)'))
      selectedZPLIndex = -1
      return
    }
    zplPrinters.forEach(p => {
      const shape = p.label.length > 0
        ? `${p.label.width}×${p.label.length}mm`
        : `${p.label.width}mm endless`
      const serial = p.serial ? ` · ${p.serial}` : ''
      const location = p.location ? ` (${p.location})` : ''
      const opt = el('option', { value: String(p.index) }, `${p.name}${serial}${location} · ${p.label.isRound ? 'ø' : ''}${shape}`)
      if (p.index === selectedZPLIndex) opt.setAttribute('selected', '')
      printerSel.append(opt)
    })
  }
  renderZPLPrinterOptions()

  const unsubscribe = api.subscribePrinters((printers) => {
    const selectedName = zplPrinters.find(p => p.index === selectedZPLIndex)?.name ?? ''
    zplPrinters = printers.filter(p => isZplCompatible(p.type))
    const next = zplPrinters.find(p => p.name === selectedName)
    selectedZPLIndex = next ? next.index : (zplPrinters[0]?.index ?? -1)
    renderZPLPrinterOptions()
    scheduleZPLPreview()
  })
  window.addEventListener('beforeunload', () => unsubscribe(), { once: true })
  printerSel.addEventListener('change', () => {
    selectedZPLIndex = parseInt((printerSel as HTMLSelectElement).value)
    scheduleZPLPreview()
  })

  const statusEl = el('div', { class: 'status-msg hidden' })
  let zplStatusTimer: number | null = null

  function showStatus(msg: string, ok: boolean, autoDismissMs = 3500): void {
    if (zplStatusTimer !== null) clearTimeout(zplStatusTimer)
    statusEl.textContent = msg
    statusEl.className = 'status-msg ' + (ok ? 'status-ok' : 'status-err')
    statusEl.classList.remove('hidden')
    if (autoDismissMs > 0) {
      zplStatusTimer = window.setTimeout(() => statusEl.classList.add('hidden'), autoDismissMs)
    }
  }

  // Inline preview
  const previewImg = el('img', { class: 'zpl-inline-preview', alt: 'ZPL preview' })
  const previewWrap = el('div', { class: 'zpl-preview-wrap' },
    el('div', { class: 'zpl-preview-placeholder' }, 'Preview will appear here'),
    previewImg,
  )

  let zplPreviewTimer: number | null = null
  async function runZPLPreview(): Promise<void> {
    if (selectedZPLIndex < 0) return
    try {
      const url = await api.previewZPL(selectedZPLIndex, state.rawZPL)
      ;(previewImg as HTMLImageElement).src = url
      previewImg.classList.remove('hidden')
      previewWrap.querySelector('.zpl-preview-placeholder')?.classList.add('hidden')

      // Shape the preview to match the label format
      const printer = zplPrinters.find(p => p.index === selectedZPLIndex)
      if (printer) {
        ;(previewWrap as HTMLElement).style.borderRadius = printer.label.isRound ? '50%' : '0'
        ;(previewWrap as HTMLElement).style.overflow = 'hidden'
        ;(previewImg as HTMLElement).style.width = ''
        ;(previewImg as HTMLElement).style.height = ''
        ;(previewImg as HTMLElement).style.maxWidth = '100%'
        ;(previewImg as HTMLElement).style.maxHeight = '100%'
        ;(previewImg as HTMLElement).style.objectFit = 'contain'
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      showStatus('Preview failed: ' + msg, false, 0)
    }
  }
  function scheduleZPLPreview(): void {
    if (zplPreviewTimer !== null) clearTimeout(zplPreviewTimer)
    zplPreviewTimer = window.setTimeout(runZPLPreview, 600)
  }

  const textarea = el('textarea', { class: 'zpl-textarea' })
  ;(textarea as HTMLTextAreaElement).spellcheck = false
  ;(textarea as HTMLTextAreaElement).value = state.rawZPL
  textarea.addEventListener('input', () => {
    state.rawZPL = (textarea as HTMLTextAreaElement).value
  })

  const previewBtn = btn('Preview', 'btn btn-secondary btn-large', () => { void runZPLPreview() })

  const sendBtn = btn('Send to Printer', 'btn btn-primary btn-large', async () => {
    if (selectedZPLIndex < 0) { showStatus('No ZPL printer available.', false); return }
    sendBtn.disabled = true
    try {
      await api.sendRawZPL(selectedZPLIndex, state.rawZPL)
      await api.recordPrint('none')
      showStatus('ZPL sent!', true)
    } catch (e) {
      showStatus('Send ZPL failed: ' + (e instanceof Error ? e.message : String(e)), false, 0)
    } finally {
      sendBtn.disabled = false
    }
  })

  return el('div', { class: 'tab-content' },
    el('div', { class: 'zpl-toolbar' },
      printerSel,
      previewBtn,
      sendBtn,
    ),
    statusEl,
    el('div', { class: 'zpl-editor-grid' },
      textarea,
      previewWrap,
    ),
  )
}

// ── Build Cable Label tab ────────────────────────────────────────────────────

function buildCableLabelTab(): HTMLElement {
  const isZplCompatible = (type: string): boolean => {
    const t = type.toLowerCase()
    return t === 'zpl' || t === 'zebra'
  }

  let zplPrinters = state.printers.filter(p => isZplCompatible(p.type))
  let selectedZPLIndex = zplPrinters.length > 0 ? zplPrinters[0].index : -1

  // Printer selector (ZPL-only)
  const printerSel = el('select', { class: 'printer-select' })
  const renderCablePrinterOptions = (): void => {
    printerSel.innerHTML = ''
    if (!zplPrinters.length) {
      printerSel.append(el('option', { value: '-1' }, '(no ZPL printers configured)'))
      selectedZPLIndex = -1
      return
    }
    zplPrinters.forEach(p => {
      const shape = p.label.length > 0
        ? `${p.label.width}×${p.label.length}mm`
        : `${p.label.width}mm endless`
      const serial = p.serial ? ` · ${p.serial}` : ''
      const location = p.location ? ` (${p.location})` : ''
      const opt = el('option', { value: String(p.index) }, `${p.name}${serial}${location} · ${p.label.isRound ? 'ø' : ''}${shape}`)
      if (p.index === selectedZPLIndex) opt.setAttribute('selected', '')
      printerSel.append(opt)
    })
  }
  renderCablePrinterOptions()

  const unsubscribe = api.subscribePrinters((printers) => {
    const selectedName = zplPrinters.find(p => p.index === selectedZPLIndex)?.name ?? ''
    zplPrinters = printers.filter(p => isZplCompatible(p.type))
    const next = zplPrinters.find(p => p.name === selectedName)
    selectedZPLIndex = next ? next.index : (zplPrinters[0]?.index ?? -1)
    renderCablePrinterOptions()
  })
  window.addEventListener('beforeunload', () => unsubscribe(), { once: true })
  printerSel.addEventListener('change', () => {
    selectedZPLIndex = parseInt((printerSel as HTMLSelectElement).value)
  })

  const statusEl = el('div', { class: 'status-msg hidden' })
  let zplStatusTimer: number | null = null

  function showStatus(msg: string, ok: boolean, autoDismissMs = 3500): void {
    if (zplStatusTimer !== null) clearTimeout(zplStatusTimer)
    statusEl.textContent = msg
    statusEl.className = 'status-msg ' + (ok ? 'status-ok' : 'status-err')
    statusEl.classList.remove('hidden')
    if (autoDismissMs > 0) {
      zplStatusTimer = window.setTimeout(() => statusEl.classList.add('hidden'), autoDismissMs)
    }
  }

  // Inline preview
  const previewImg = el('img', { class: 'zpl-inline-preview', alt: 'Cable label preview' })
  const previewWrap = el('div', { class: 'zpl-preview-wrap' },
    el('div', { class: 'zpl-preview-placeholder' }, 'Preview will appear here'),
    previewImg,
  )

  async function runPreview(): Promise<void> {
    if (selectedZPLIndex < 0) return
    try {
      const url = await api.previewZPL(selectedZPLIndex, generateZPL())
      ;(previewImg as HTMLImageElement).src = url
      previewImg.classList.remove('hidden')
      previewWrap.querySelector('.zpl-preview-placeholder')?.classList.add('hidden')
      const printer = zplPrinters.find(p => p.index === selectedZPLIndex)
      if (printer) {
        ;(previewWrap as HTMLElement).style.borderRadius = printer.label.isRound ? '50%' : '0'
        ;(previewWrap as HTMLElement).style.overflow = 'hidden'
        ;(previewImg as HTMLElement).style.maxWidth = '100%'
        ;(previewImg as HTMLElement).style.maxHeight = '100%'
        ;(previewImg as HTMLElement).style.objectFit = 'contain'
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      showStatus('Preview failed: ' + msg, false, 0)
    }
  }

  // Text inputs
  const textInput1 = el('input', { type: 'text', class: 'text-input', placeholder: 'Line 1 (max 15 chars)…', maxlength: '15' })
  const textInput2 = el('input', { type: 'text', class: 'text-input', placeholder: 'Line 2 (max 15 chars)…', maxlength: '15' })

  // Generate ZPL function
  function generateZPL(): string {
    const input1 = (textInput1 as HTMLInputElement).value || ''
    const input2 = (textInput2 as HTMLInputElement).value || ''
    return state.cableLabelZPLTemplate
      .replace(/\$input1\$/g, input1)
      .replace(/\$input2\$/g, input2)
  }

  // ZPL display (read-only)
  const zplDisplay = el('textarea', { class: 'zpl-textarea', readonly: '' })
  ;(zplDisplay as HTMLTextAreaElement).spellcheck = false
  ;(zplDisplay as HTMLTextAreaElement).value = generateZPL()

  let zplStatusUpdateTimer: number | null = null

  function updateZPLDisplay(): void {
    if (zplStatusUpdateTimer !== null) clearTimeout(zplStatusUpdateTimer)
    zplStatusUpdateTimer = window.setTimeout(() => {
      ;(zplDisplay as HTMLTextAreaElement).value = generateZPL()
    }, 100)
  }

  textInput1.addEventListener('input', () => {
    updateZPLDisplay()
  })

  textInput2.addEventListener('input', () => {
    updateZPLDisplay()
  })

  const previewBtn = btn('Preview', 'btn btn-secondary btn-large', () => { void runPreview() })
  const sendBtn = btn('Send to Printer', 'btn btn-primary btn-large', async () => {
    if (selectedZPLIndex < 0) { showStatus('No ZPL printer available.', false); return }
    const input1 = (textInput1 as HTMLInputElement).value.trim()
    const input2 = (textInput2 as HTMLInputElement).value.trim()
    if (!input1 && !input2) { showStatus('Enter at least one line of text.', false); return }
    sendBtn.disabled = true
    try {
      const zpl = generateZPL()
      await api.sendRawZPL(selectedZPLIndex, zpl)
      await api.recordPrint('none')
      showStatus('Cable label sent!', true)
    } catch (e) {
      showStatus('Send failed: ' + (e instanceof Error ? e.message : String(e)), false, 0)
    } finally {
      sendBtn.disabled = false
    }
  })

  // Trigger initial display update
  updateZPLDisplay()

  return el('div', { class: 'tab-content' },
    el('div', { class: 'zpl-toolbar' },
      printerSel,
      previewBtn,
      sendBtn,
    ),
    statusEl,
    textInput1,
    textInput2,
    el('div', { class: 'zpl-editor-grid' },
      zplDisplay,
      previewWrap,
    ),
  )
}

// ── Build ESP32 Flasher tab ────────────────────────────────────────────────

interface FirmwareEnvEntry {
  env: string
  manifestURL: string
  firmwareURL: string
}

function buildESP32FlasherTab(): HTMLElement {
  const root = el('div', { class: 'tab-content esp32-flasher-tab' })
  const statusEl = el('div', { class: 'status-msg hidden' })
  const directFlashWrap = el('div', { class: 'esp32-direct-flash-wrap hidden' })
  const installEl = document.createElement('esp-web-install-button') as HTMLElement
  const installButton = btn('Flash Stikka Firmware', 'btn btn-primary btn-large', () => {})
  installButton.setAttribute('slot', 'activate')
  installEl.append(installButton)
  const downloadLink = el('a', { class: 'btn btn-secondary', href: '#' }, 'Download firmware.bin')
  directFlashWrap.append(el('div', { class: 'btn-row' }, installEl, downloadLink))

  function showEntry(entry: FirmwareEnvEntry): void {
    installEl.setAttribute('manifest', entry.manifestURL)
    downloadLink.href = entry.firmwareURL
    downloadLink.setAttribute('download', `stikka-${entry.env}-firmware.bin`)
    directFlashWrap.classList.remove('hidden')
    statusEl.textContent = `Ready: ${entry.env}`
    statusEl.className = 'status-msg status-ok'
    statusEl.classList.remove('hidden')
  }

  function showError(message: string): void {
    installEl.removeAttribute('manifest')
    directFlashWrap.classList.add('hidden')
    statusEl.textContent = message
    statusEl.className = 'status-msg status-err'
    statusEl.classList.remove('hidden')
  }

  const firmwareIndexURL = `${import.meta.env.BASE_URL}firmware/index.json`
  fetch(firmwareIndexURL, { cache: 'no-store' })
    .then(async res => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json() as Promise<{
        environments?: Array<{
          env: string
          basePath: string
          manifest?: string
          files?: { firmware?: string }
        }>
      }>
    })
    .then(index => {
      const rawEnvs = index.environments ?? []
      const first = rawEnvs[0]
      if (!first) {
        throw new Error('No firmware environments found in index.json')
      }
      const manifestURL = new URL(
        `${import.meta.env.BASE_URL}firmware/${first.env}/${first.manifest ?? 'manifest.json'}`,
        window.location.href,
      ).toString()
      const firmwareURL = new URL(
        `${import.meta.env.BASE_URL}firmware/${first.env}/${first.files?.firmware ?? 'firmware.bin'}`,
        window.location.href,
      ).toString()
      showEntry({ env: first.env, manifestURL, firmwareURL })
    })
    .catch(err => {
      showError(`Firmware index missing. Run build-firmware first. (${String(err)})`)
    })

  root.append(
    section('ESP32 Stikka Firmware',
      statusEl,
      directFlashWrap,
      el('p', {}, 'Direct flashing works in Chromium-based browsers over HTTPS or localhost.'),
      el('p', {}, 'After first boot, if Wi-Fi is not configured or cannot connect, the firmware starts a fallback access point. Connect to it to choose your printer brand and connection method, then finish setup on your normal network.'),
      el('p', {},
        'Fallback AP SSID: ',
        el('code', {}, 'Stikka-<chip suffix>'),
        ' | Password: ',
        el('code', {}, 'stikkaesp32'),
        ' | AP IP: ',
        el('code', {}, '1.2.3.4'),
      ),
    ),
  )

  return root
}

// ── Build About tab ───────────────────────────────────────────────────────────

function buildAboutTab(): HTMLElement {
  const connectionEl = el('div', { class: 'status-msg' })
  const statsEl = el('div', { class: 'about-stats' })
  const readmeTitleEl = el('h3', {}, 'README')
  const readmeEl = el('div', { class: 'about-readme' })
  const root = el('div', { class: 'tab-content' }, connectionEl, statsEl, readmeTitleEl, readmeEl)

  // ── MQTT broker connection ──
  function updateConnectionInfo(): void {
    const target = api.getConnectionLabel()
    const conn = api.getConnectionState()
    if (conn.connected) {
      connectionEl.textContent = `Connected to ${target}`
      connectionEl.className = 'status-msg status-ok'
    } else {
      const reason = conn.lastError ? ` (${conn.lastError})` : ''
      connectionEl.textContent = `Disconnected from ${target}${reason}`
      connectionEl.className = 'status-msg status-err'
    }
  }
  updateConnectionInfo()
  const connectionSubscription = api.subscribeConnection(() => updateConnectionInfo())
  window.addEventListener('beforeunload', () => connectionSubscription(), { once: true })

  // Load stats — shared globally across all browsers via Supabase (see
  // recordPrint()/subscribeSharedStats() in mqtt-api.ts), so this re-renders
  // live whenever any visitor prints, not just on tab open.
  function renderStats(s: PrintStats): void {
    const rows: Array<[string, number]> = [
      ['Cats',            s.printed_cats],
      ['Dogs',            s.printed_dogs],
      ['Dinos',           s.printed_dinos],
      ['Webcam',          s.printed_webcam_images],
      ['Uploaded images', s.printed_uploaded_images],
      ['No image',        s.printed_without_image],
      ['Total',           s.printed_total],
    ]
    const tbody = el('tbody')
    for (const [label, count] of rows) {
      const isTotals = label === 'Total'
      const tr = el('tr', { class: isTotals ? 'stats-total-row' : '' },
        el('td', {}, label),
        el('td', { class: 'stats-count' }, String(count)),
      )
      tbody.append(tr)
    }
    statsEl.innerHTML = ''
    statsEl.append(
      el('h3', {}, 'Print Statistics'),
      el('table', { class: 'stats-table' },
        el('thead', {},
          el('tr', {},
            el('th', {}, 'Source'),
            el('th', {}, 'Count'),
          ),
        ),
        tbody,
      ),
    )
  }
  api.fetchStats().then(renderStats).catch(() => {
    statsEl.append(el('p', { class: 'status-err' }, 'Could not load statistics.'))
  })
  const statsSubscription = api.subscribeSharedStats(renderStats)
  window.addEventListener('beforeunload', () => statsSubscription(), { once: true })

  // Load README

  api.fetchReadme().then(md => {
    const html = marked.parse(md) as string
    const contentEl = el('div')
    contentEl.innerHTML = html
    readmeEl.append(contentEl)
  }).catch(() => {
    readmeEl.append(
      el('p', { class: 'status-err' }, 'Could not load README.')
    )
  })

  return root
}
// ── Main app builder ─────────────────────────────────────────────────────────

export async function initApp(
  appEl: HTMLElement,
  initialState: AppState,
  appName = 'Gostikka',
  appSubtitle = '',
  zplRawEnabled = true,
  cableLabelEnabled = false,
  textOverlayEnabled = true,
): Promise<void> {
  state = initialState
  await loadAllFonts(state.fonts)

  const printerLabel = (p: PrinterInfo): string => {
    const shape = p.label.length > 0
      ? `${p.label.width}×${p.label.length}mm`
      : `${p.label.width}mm endless`
    const serial = p.serial ? ` · ${p.serial}` : ''
    const location = p.location ? ` (${p.location})` : ''
    return `${p.name}${serial}${location} · ${p.label.isRound ? 'ø' : ''}${shape}`
  }

  // ── Webcam ──
  const webcam = buildWebcamDialog(dataURL => {
    revokeSource()
    state.sourceImageURL = dataURL
    state.imageSourceKind = 'webcam'
    schedulePreview()
  })

  // ── Preview canvas ──
  previewCanvas = el('canvas', { class: 'preview-canvas' })

  // ── File upload zone ──
  const uploadInput = el('input', { type: 'file', accept: 'image/*,.pdf', class: 'hidden', id: 'upload-input' })
  uploadInput.addEventListener('change', () => {
    const f = (uploadInput as HTMLInputElement).files?.[0]
    if (f) void handleFileUpload(f)
  })
  const uploadZone = el('label', { for: 'upload-input', class: 'upload-zone' },
    uploadInput,
    el('span', {}, 'Click or drop image / PDF'),
  )
  uploadZone.addEventListener('dragover', e => { e.preventDefault(); uploadZone.classList.add('drag-over') })
  uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('drag-over'))
  uploadZone.addEventListener('drop', e => {
    e.preventDefault()
    uploadZone.classList.remove('drag-over')
    const f = (e as DragEvent).dataTransfer?.files[0]
    if (f) void handleFileUpload(f)
  })

  // ── Printer selector ──
  // `#<slug>` in the URL preselects a printer once it shows up in the
  // (async, discovery-driven) printer list; cleared once matched so it
  // doesn't keep overriding a later manual selection. Matching is done on
  // slugified names (lowercase, `-` instead of any special/space char), so
  // e.g. `#my-printer-1` matches a printer literally named "My Printer #1".
  const rawHashSlug = window.location.hash.slice(1)
  let pendingPrinterSlug: string | null = null
  if (rawHashSlug) {
    try { pendingPrinterSlug = slugify(decodeURIComponent(rawHashSlug)) }
    catch { pendingPrinterSlug = slugify(rawHashSlug) }
  }
  const printerSel = el('select', { class: 'printer-select' })
  const mqttStateEl = el('div', { class: 'status-msg hidden' })

  function renderPrinterOptions(): void {
    printerSel.innerHTML = ''
    if (!state.printers.length) {
      printerSel.append(el('option', { value: '-1' }, '(no printers configured)'))
      state.selectedPrinterIndex = -1
      return
    }
    state.printers.forEach((p, i) => {
      const o = el('option', { value: String(i) }, printerLabel(p))
      if (i === state.selectedPrinterIndex) o.setAttribute('selected', '')
      printerSel.append(o)
    })
  }

  function updateMQTTStateHint(): void {
    const conn = api.getConnectionState()
    if (!conn.connected) {
      const reason = conn.lastError ? ` (${conn.lastError})` : ''
      mqttStateEl.textContent = `Disconnected from ${api.getConnectionLabel()}${reason}`
      mqttStateEl.className = 'status-msg status-err'
      mqttStateEl.classList.remove('hidden')
      return
    }

    const selectedPrinter = state.printers[state.selectedPrinterIndex]
    if (selectedPrinter && api.isDummyPrinter(selectedPrinter.name)) {
      mqttStateEl.textContent = 'Using frontend dummy printer fallback. Jobs will publish over MQTT without discovered printer status.'
      mqttStateEl.className = 'status-msg status-ok'
      mqttStateEl.classList.remove('hidden')
      return
    }

    const meta = api.getPrinterMetaByIndex(state.selectedPrinterIndex)
    if (!meta) {
      mqttStateEl.textContent = 'Waiting for printer status ...'
      mqttStateEl.className = 'status-msg status-err'
      mqttStateEl.classList.remove('hidden')
      return
    }
    if (meta.online && !meta.busy && !meta.lastError && meta.roll === 'ok') {
      mqttStateEl.classList.add('hidden')
      return
    }
    const mode = meta.online ? (meta.busy ? 'busy' : 'online') : 'offline'
    const extra = meta.lastError ? ` · ${meta.lastError}` : ''
    const roll = meta.roll === 'ok' ? '' : ` · label roll ${meta.roll}`
    mqttStateEl.textContent = `Printer state: ${mode}${extra}${roll}`
    mqttStateEl.className = 'status-msg ' + (meta.online ? 'status-ok' : 'status-err')
    mqttStateEl.classList.remove('hidden')
  }

  renderPrinterOptions()

  printerSel.addEventListener('change', () => {
    state.selectedPrinterIndex = parseInt((printerSel as HTMLSelectElement).value)
    updateMQTTStateHint()
    updateLocalPrinterControls()
    schedulePreview()
  })

  const printerSubscription = api.subscribePrinters((printers) => {
    const currentName = state.printers[state.selectedPrinterIndex]?.name ?? ''
    state.printers = printers

    if (!printers.length) {
      state.selectedPrinterIndex = -1
    } else {
      const urlMatch = pendingPrinterSlug
        ? printers.findIndex(p => slugify(p.name) === pendingPrinterSlug)
        : -1
      if (urlMatch >= 0) {
        state.selectedPrinterIndex = urlMatch
        pendingPrinterSlug = null
      } else {
        const match = printers.findIndex(p => p.name === currentName)
        state.selectedPrinterIndex = match >= 0 ? match : 0
      }
    }

    renderPrinterOptions()
    updateMQTTStateHint()
    updateLocalPrinterControls()
    schedulePreview()
  })

  window.addEventListener('beforeunload', () => printerSubscription(), { once: true })
  updateMQTTStateHint()

  // ── Local printer (connected directly to this browser, via Web Serial or
  // QZ Tray -- Serial covers printers that show up as a virtual COM port
  // with no extra install; QZ Tray covers the rest, via a local companion
  // app the visitor installs once, going through the printer's existing OS
  // driver instead of fighting it the way WebUSB would) ──
  const localNameInput = el('input', { type: 'text', value: 'Local printer' })
  const localTypeSel = el('select', {},
    el('option', { value: 'zpl' }, 'ZPL (Zebra)'),
    el('option', { value: 'brother_ql' }, 'Brother QL'),
    el('option', { value: 'seiko_slp' }, 'Seiko SLP'),
  )
  const localConnSel = el('select', {},
    el('option', { value: 'serial' }, 'Serial (virtual COM port)'),
    el('option', { value: 'qz' }, "QZ Tray (if it doesn't show up as Serial)"),
  )
  const localQzPrinterSel = el('select', {})
  const localQzRow = el('div', { class: 'select-row' }, el('label', {}, 'QZ Tray printer'), localQzPrinterSel)
  localQzRow.classList.add('hidden')

  async function refreshQzPrinters(): Promise<void> {
    localQzPrinterSel.innerHTML = ''
    localQzPrinterSel.append(el('option', { value: '' }, 'Connecting to QZ Tray...'))
    try {
      await connectQz()
      const names = await listQzPrinters()
      localQzPrinterSel.innerHTML = ''
      if (!names.length) {
        localQzPrinterSel.append(el('option', { value: '' }, '(no printers found)'))
        return
      }
      for (const name of names) localQzPrinterSel.append(el('option', { value: name }, name))
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      localQzPrinterSel.innerHTML = ''
      localQzPrinterSel.append(el('option', { value: '' }, 'Error -- see status message'))
      showStatus(msg, false, 0)
    }
  }

  localConnSel.addEventListener('change', () => {
    const isQz = (localConnSel as HTMLSelectElement).value === 'qz'
    localQzRow.classList.toggle('hidden', !isQz)
    if (isQz) void refreshQzPrinters()
  })
  const localDpiInput = el('input', { type: 'number', value: '203', min: '1' })
  const localWidthInput = el('input', { type: 'number', value: '50', step: '0.1', min: '1' })
  const localLengthInput = el('input', { type: 'number', value: '25', step: '0.1', min: '0' })
  const localConnectBtn = btn('Connect', 'btn btn-secondary', async () => {
    localConnectBtn.disabled = true
    try {
      const printerConfig = {
        name: (localNameInput as HTMLInputElement).value.trim() || 'Local printer',
        type: (localTypeSel as HTMLSelectElement).value,
        dpi: parseInt((localDpiInput as HTMLInputElement).value, 10) || 203,
        label: {
          width: parseFloat((localWidthInput as HTMLInputElement).value) || 50,
          length: parseFloat((localLengthInput as HTMLInputElement).value) || 0,
          isRound: false,
          verticalOffset: 0,
          cut: false,
        },
      }
      const connType = (localConnSel as HTMLSelectElement).value
      let printer: PrinterInfo
      if (connType === 'qz') {
        const qzPrinterName = (localQzPrinterSel as HTMLSelectElement).value
        if (!qzPrinterName) throw new Error('Pick a printer from the QZ Tray list first.')
        printer = api.addLocalQzPrinter(printerConfig, qzPrinterName)
      } else {
        printer = await api.addLocalSerialPrinter(printerConfig)
      }
      // addLocal*Printer() already triggered the printerListeners
      // notification (and with it, the subscribePrinters callback above,
      // which re-populates state.printers but re-selects by matching the
      // *previous* selection's name) -- so select the new printer explicitly.
      const idx = state.printers.findIndex(p => p.index === printer.index)
      if (idx >= 0) state.selectedPrinterIndex = idx
      renderPrinterOptions()
      updateMQTTStateHint()
      schedulePreview()
      localPanel.classList.add('hidden')
      showStatus(`Connected to ${printer.name}.`, true)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      showStatus('Could not connect: ' + msg, false, 0)
    } finally {
      localConnectBtn.disabled = false
    }
  })
  const localPanel = el('div', { class: 'local-printer-panel hidden' },
    el('div', { class: 'select-row' }, el('label', {}, 'Name'), localNameInput),
    el('div', { class: 'select-row' }, el('label', {}, 'Protocol'), localTypeSel),
    el('div', { class: 'select-row' }, el('label', {}, 'Connection'), localConnSel),
    localQzRow,
    el('div', { class: 'select-row' }, el('label', {}, 'DPI'), localDpiInput),
    el('div', { class: 'select-row' }, el('label', {}, 'Label width (mm)'), localWidthInput),
    el('div', { class: 'select-row' }, el('label', {}, 'Label length (mm, 0 = endless)'), localLengthInput),
    localConnectBtn,
  )
  const connectLocalBtn = btn('+ Local printer', 'btn btn-secondary', () => {
    if (!isSerialSupported() && !isQzAvailable()) {
      showStatus("This browser can't connect to local printers (needs Chrome or Edge).", false, 0)
      return
    }
    localPanel.classList.toggle('hidden')
  })
  const disconnectLocalBtn = btn('Disconnect', 'btn btn-secondary', async () => {
    const printer = state.printers[state.selectedPrinterIndex]
    if (!printer?.serialPort) return
    await api.removeLocalPrinter(printer.index)
  })
  function updateLocalPrinterControls(): void {
    const printer = state.printers[state.selectedPrinterIndex]
    disconnectLocalBtn.classList.toggle('hidden', !printer?.serialPort)
  }
  updateLocalPrinterControls()

  // ── Print / Download buttons ──
  const statusEl = el('div', { class: 'status-msg hidden' })
  let statusTimer: number | null = null

  function showStatus(msg: string, ok: boolean, autoDismissMs = 3500): void {
    if (statusTimer !== null) clearTimeout(statusTimer)
    statusEl.textContent = msg
    statusEl.className = 'status-msg ' + (ok ? 'status-ok' : 'status-err')
    statusEl.classList.remove('hidden')
    if (autoDismissMs > 0) {
      statusTimer = window.setTimeout(() => statusEl.classList.add('hidden'), autoDismissMs)
    }
  }

  const printBtn = btn('Print Stikka', 'btn btn-primary btn-large', async () => {
    const printer = state.printers[state.selectedPrinterIndex]
    if (!printer) { alert('Select a printer.'); return }
    printBtn.disabled = true
    statusEl.classList.add('hidden')
    try {
      const rendered = await renderLabel(state, printer)
      console.log(`[print] rendered canvas: ${rendered.width}x${rendered.height}px, printer.dpi=${printer.dpi}, label=${printer.label.width}x${printer.label.length}mm, dither=${state.ditherPreview}`)
      await api.printImage(printer.index, rendered.toDataURL('image/png'))
      await api.recordPrint(state.imageSourceKind)
      showStatus('Print job sent!', true)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      showStatus('Print error: ' + msg, false, 0)  // 0 = stay visible until next action
    } finally {
      printBtn.disabled = false
    }
  })

  const downloadBtn = btn('Download', 'btn btn-secondary btn-large', async () => {
    const printer = state.printers[state.selectedPrinterIndex]
    if (!printer) { alert('Select a printer.'); return }
    downloadBtn.disabled = true
    try {
      const rendered = await renderLabel(state, printer)
      const a = el('a', { download: 'stikka.png', href: rendered.toDataURL('image/png') })
      a.click()
    } finally {
      downloadBtn.disabled = false
    }
  })

  // ── Tab system ──
  const allTabs: Array<{ name: string; panel: HTMLElement }> = [
    { name: 'Label',   panel: el('div', { class: 'tab-panel active', id: 'tab-label' }) },
    ...(zplRawEnabled ? [{ name: 'Raw ZPL', panel: el('div', { class: 'tab-panel', id: 'tab-zpl' }) }] : []),
    ...(cableLabelEnabled ? [{ name: 'Cable Label', panel: el('div', { class: 'tab-panel', id: 'tab-cable' }) }] : []),
    { name: 'About', panel: el('div', { class: 'tab-panel', id: 'tab-about' }) },
    { name: 'ESP32 Flasher', panel: el('div', { class: 'tab-panel', id: 'tab-esp32-flasher' }) },
    { name: 'Fonts', panel: el('div', { class: 'tab-panel', id: 'tab-fonts' }) },
  ]
  const rightTabNames = new Set(['ESP32 Flasher', 'Fonts'])
  const firstRightTabIndex = allTabs.findIndex(t => rightTabNames.has(t.name))
  const tabBtns: HTMLButtonElement[] = []
  const tabPanels = allTabs.map(t => t.panel)

  allTabs.forEach(({ name }, i) => {
    const isRightGroup = rightTabNames.has(name)
    const isRightStart = i === firstRightTabIndex
    const b = el('button', {
      class: 'tab-btn'
        + (i === 0 ? ' active' : '')
        + (isRightGroup ? ' tab-btn-right-group' : '')
        + (isRightStart ? ' tab-btn-right' : ''),
    }, name)
    b.addEventListener('click', () => {
      tabBtns.forEach(tb => tb.classList.remove('active'))
      tabPanels.forEach(tp => tp.classList.remove('active'))
      b.classList.add('active')
      tabPanels[i].classList.add('active')
    })
    tabBtns.push(b)
  })

  // ── Theme control ──
  const themeAttr = document.documentElement.dataset.theme
  const currentTheme = (themeAttr === 'dark' || themeAttr === 'haxor' ? themeAttr : 'light') as Theme
  const themeSelect = select('Theme', ['light', 'dark', 'haxor'] as const, currentTheme, v => {
    applyTheme(v)
    saveTheme(v)
  })
  themeSelect.classList.add('theme-select-row')

  // ── Label tab layout ──
  const labelTab = tabPanels[0]
  labelTab.append(
    // Printer row
    el('div', { class: 'printer-row' },
      printerSel,
      connectLocalBtn,
      disconnectLocalBtn,
      downloadBtn,
      printBtn,
    ),
    localPanel,
    statusEl,
    mqttStateEl,
    el('hr', {}),
    // Main grid: preview | controls
    el('div', { class: 'main-grid' },
      // Left: preview + upload
      el('div', { class: 'preview-col' },
        el('div', { class: 'preview-wrap' }, previewCanvas),
        uploadZone,
      ),
      // Right: control panels
      el('div', { class: 'controls-col' },
        buildImageControls(webcam),
        ...(textOverlayEnabled ? [buildTextOverlaySection()] : []),
        buildBarcodeControls(),
      ),
    ),
  )

  // ── Other tabs ──
  const getPanel = (id: string) => tabPanels.find(p => p.id === id)!
  if (zplRawEnabled) getPanel('tab-zpl').append(buildZPLTab())
  if (cableLabelEnabled) getPanel('tab-cable').append(buildCableLabelTab())
  getPanel('tab-esp32-flasher').append(buildESP32FlasherTab())
  getPanel('tab-about').append(buildAboutTab())
  getPanel('tab-fonts').append(buildFontsTab())

  // ── Root structure ──
  appEl.innerHTML = ''
  appEl.append(
    el('div', { class: 'github-ribbon' },
      el('a', {
        href: api.getSourceRepoURL(),
        target: '_blank',
        rel: 'noopener noreferrer',
        'aria-label': 'Fork me on GitHub',
      }, 'Fork me on GitHub'),
    ),
    el('header', { class: 'app-header' },
      el('div', { class: 'header-title' }, appName),
      ...(appSubtitle ? [el('div', { class: 'header-subtitle' }, appSubtitle)] : []),
    ),
    el('main', { class: 'app-main' },
      el('div', { class: 'tab-bar' }, ...tabBtns, themeSelect),
      ...tabPanels,
    ),
  )

  // Initial preview
  schedulePreview()
}
