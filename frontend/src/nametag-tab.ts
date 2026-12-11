// Nametag tab: the classic "HELLO my name is" sticker. Drawn straight onto a
// canvas at the selected printer's resolution and label size, so it prints
// through the same image path as the Label tab (any printer type).

import * as api from './api'
import { state } from './app-state'
import { loadFont } from './editor'
import type { PrinterInfo } from './types'
import { el, btn, select, section } from './dom-helpers'
import { followPrinterLink } from './printer-link'

const DISPLAY_FONT = "jersey10, 'Hack', sans-serif"

interface NametagOptions {
  name: string
  subtitle: string
  fontName: string
  placeholder?: boolean
}

// Largest font size (px) that keeps `text` within maxW x maxH.
function fitFontSize(ctx: CanvasRenderingContext2D, text: string, family: string, maxW: number, maxH: number): number {
  ctx.font = `100px ${family}`
  const width = ctx.measureText(text).width || 1
  return Math.max(6, Math.min(maxH, (100 * maxW) / width))
}

function drawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  family: string,
  cx: number,
  cy: number,
  maxW: number,
  maxH: number,
): void {
  ctx.font = `${fitFontSize(ctx, text, family, maxW, maxH)}px ${family}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, cx, cy)
}

// Draws the tag in landscape (long side horizontal), then turns it 90° onto
// portrait labels so it always fills the label.
export async function renderNametag(printer: PrinterInfo, o: NametagOptions): Promise<HTMLCanvasElement> {
  await Promise.all([
    document.fonts.load("40px jersey10"),
    (async () => {
      const info = state.fonts.find(f => f.name === o.fontName)
      if (info) await loadFont(info)
    })(),
  ])

  const wPx = Math.round((printer.label.width / 25.4) * printer.dpi)
  // Endless rolls have no length: use a classic nametag aspect ratio.
  const hPx = printer.label.length > 0 ? Math.round((printer.label.length / 25.4) * printer.dpi) : Math.round(wPx * 0.6)
  const portrait = hPx > wPx
  const LW = portrait ? hPx : wPx
  const LH = portrait ? wPx : hPx

  const art = document.createElement('canvas')
  art.width = LW
  art.height = LH
  const ctx = art.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, LW, LH)

  // Round labels lose their corners, so pull everything in.
  const pad = LH * (printer.label.isRound ? 0.1 : 0.03)
  const line = LH * 0.03
  const x = pad
  const y = pad
  const w = LW - 2 * pad
  const h = LH - 2 * pad

  ctx.strokeStyle = '#000'
  ctx.lineWidth = line
  ctx.strokeRect(x + line / 2, y + line / 2, w - line, h - line)

  // Header band: HELLO / my name is, white on black.
  const bandH = h * 0.38
  ctx.fillStyle = '#000'
  ctx.fillRect(x, y, w, bandH)
  ctx.fillStyle = '#fff'
  drawText(ctx, 'HELLO', DISPLAY_FONT, x + w / 2, y + bandH * 0.4, w * 0.8, bandH * 0.55)
  drawText(ctx, 'my name is', DISPLAY_FONT, x + w / 2, y + bandH * 0.82, w * 0.6, bandH * 0.22)

  // Name (and optional second line) below.
  const areaY = y + bandH
  const areaH = h - bandH
  const family = `'${o.fontName}', sans-serif`
  ctx.fillStyle = o.placeholder ? '#bbb' : '#000'
  const name = o.name || 'Your name'
  if (o.subtitle) {
    drawText(ctx, name, family, x + w / 2, areaY + areaH * 0.38, w * 0.88, areaH * 0.5)
    ctx.fillStyle = '#000'
    drawText(ctx, o.subtitle, family, x + w / 2, areaY + areaH * 0.8, w * 0.8, areaH * 0.2)
  } else {
    drawText(ctx, name, family, x + w / 2, areaY + areaH / 2, w * 0.88, areaH * 0.7)
  }

  if (!portrait) return art
  const out = document.createElement('canvas')
  out.width = wPx
  out.height = hPx
  const octx = out.getContext('2d')!
  octx.translate(0, hPx)
  octx.rotate(-Math.PI / 2)
  octx.drawImage(art, 0, 0)
  return out
}

export function buildNametagTab(): HTMLElement {
  let printers = state.printers
  // `#<slug>` picks the printer here too (see printer-link.ts).
  const printerLink = followPrinterLink(() => {
    const linked = printerLink.take(printers)
    if (!linked) return
    selectedIndex = linked.index
    renderPrinterOptions()
    schedulePreview()
  })
  let selectedIndex = (printerLink.take(printers) ?? printers[0])?.index ?? -1

  // ── Printer picker ──
  const printerSel = el('select', { class: 'printer-select' })
  const renderPrinterOptions = (): void => {
    printerSel.innerHTML = ''
    if (!printers.length) {
      printerSel.append(el('option', { value: '-1' }, '(no printers online)'))
      selectedIndex = -1
      return
    }
    for (const p of printers) {
      const shape = p.label.length > 0 ? `${p.label.width}×${p.label.length}mm` : `${p.label.width}mm endless`
      const opt = el('option', { value: String(p.index) }, `${p.name} · ${p.label.isRound ? 'ø' : ''}${shape}`)
      if (p.index === selectedIndex) opt.setAttribute('selected', '')
      printerSel.append(opt)
    }
  }
  renderPrinterOptions()
  printerSel.addEventListener('change', () => {
    selectedIndex = parseInt((printerSel as HTMLSelectElement).value)
    schedulePreview()
  })
  const unsubscribe = api.subscribePrinters(next => {
    const currentName = printers.find(p => p.index === selectedIndex)?.name ?? ''
    printers = next
    selectedIndex = (printerLink.take(next) ?? next.find(p => p.name === currentName) ?? next[0])?.index ?? -1
    renderPrinterOptions()
    schedulePreview()
  })
  window.addEventListener('beforeunload', () => unsubscribe(), { once: true })

  // ── Inputs ──
  const nameInput = el('input', { type: 'text', class: 'text-input', placeholder: 'Name…', maxlength: '40', autocomplete: 'off' }) as HTMLInputElement
  const subtitleInput = el('input', { type: 'text', class: 'text-input', placeholder: 'Second line (optional): handle, pronouns…', maxlength: '40', autocomplete: 'off' }) as HTMLInputElement
  const fontNames = state.fonts.map(f => f.name)
  let fontName = fontNames.includes(state.fontName) ? state.fontName : (fontNames[0] ?? 'sans-serif')
  const fontRow = fontNames.length > 0
    ? select('Font', fontNames, fontName, v => { fontName = v; schedulePreview() })
    : el('div')

  // ── Preview ──
  const previewCanvas = el('canvas', { class: 'preview-canvas nametag-preview' }) as HTMLCanvasElement
  const previewWrap = el('div', { class: 'preview-wrap' }, previewCanvas)
  let previewTimer: number | null = null
  let previewSeq = 0

  function schedulePreview(): void {
    if (previewTimer !== null) clearTimeout(previewTimer)
    previewTimer = window.setTimeout(() => { void runPreview() }, 120)
  }

  async function runPreview(): Promise<void> {
    const printer = printers.find(p => p.index === selectedIndex)
    if (!printer) return
    const seq = ++previewSeq
    const rendered = await renderNametag(printer, {
      name: nameInput.value.trim(),
      subtitle: subtitleInput.value.trim(),
      fontName,
      placeholder: !nameInput.value.trim(),
    })
    if (seq !== previewSeq) return // a newer render is already on its way
    previewCanvas.width = rendered.width
    previewCanvas.height = rendered.height
    previewCanvas.getContext('2d')!.drawImage(rendered, 0, 0)
  }
  nameInput.addEventListener('input', schedulePreview)
  subtitleInput.addEventListener('input', schedulePreview)

  // ── Status + print ──
  const statusEl = el('div', { class: 'status-msg hidden' })
  let statusTimer: number | null = null
  function showStatus(msg: string, ok: boolean, autoDismissMs = 3500): void {
    if (statusTimer !== null) clearTimeout(statusTimer)
    statusEl.textContent = msg
    statusEl.className = 'status-msg ' + (ok ? 'status-ok' : 'status-err')
    if (autoDismissMs > 0) statusTimer = window.setTimeout(() => statusEl.classList.add('hidden'), autoDismissMs)
  }

  const printBtn = btn('Print nametag', 'btn btn-primary btn-large', async () => {
    const printer = printers.find(p => p.index === selectedIndex)
    if (!printer) { showStatus('Select a printer.', false); return }
    if (!nameInput.value.trim()) { showStatus('Enter a name.', false); return }
    printBtn.disabled = true
    try {
      const rendered = await renderNametag(printer, { name: nameInput.value.trim(), subtitle: subtitleInput.value.trim(), fontName })
      await api.printImage(printer.index, rendered.toDataURL('image/png'))
      await api.recordPrint('nametag', printer.index)
      showStatus('Nametag sent!', true)
    } catch (e) {
      showStatus('Print error: ' + (e instanceof Error ? e.message : String(e)), false, 0)
    } finally {
      printBtn.disabled = false
    }
  })

  schedulePreview()

  // Same shape as the Label tab: printer row, then preview | control sections.
  return el('div', { class: 'tab-content' },
    el('div', { class: 'printer-row' }, printerSel, printBtn),
    statusEl,
    el('hr', {}),
    el('div', { class: 'main-grid' },
      el('div', { class: 'preview-col' }, previewWrap),
      el('div', { class: 'controls-col controls-col-single' },
        section('Nametag', nameInput, subtitleInput, fontRow),
      ),
    ),
  )
}
