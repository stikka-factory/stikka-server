// 40c3 Citizen tab: build a face by hand from the part SVGs in
// public/assets/Citizens/<Category>/. Each category takes zero or one part,
// and every part can be moved, scaled, rotated and flipped on a canvas. The
// result prints through the same image path as the Label tab.

import * as api from './api'
import { state } from './app-state'
import type { PrinterInfo } from './types'
import { el, btn, select, slider, resetSlider, toggle, section } from './dom-helpers'

const ASSET_BASE = `${import.meta.env.BASE_URL}assets/Citizens/`
const BG = '#2D3F2A'
const SIZE = 1000 // square working canvas
const STORE_KEY = 'citizen40c3-v1'

// Draw order, back to front. `def` = default placement relative to a head-sized box.
interface Category {
  key: string
  label: string
  def: { w?: number; h?: number; anchor: 'top' | 'center' | 'bottom'; cy: number }
}
const CATS: Category[] = [
  { key: 'Bodies', label: 'Body',  def: { w: 1.15, anchor: 'top',    cy: 0.42 } },
  { key: 'Heads',  label: 'Head',  def: { w: 1.0,  anchor: 'center', cy: 0 } },
  { key: 'Hair',   label: 'Hair',  def: { w: 1.0,  anchor: 'bottom', cy: -0.18 } },
  { key: 'Eyes',   label: 'Eyes',  def: { w: 0.62, anchor: 'center', cy: -0.05 } },
  { key: 'Noses',  label: 'Nose',  def: { h: 0.26, anchor: 'center', cy: 0.12 } },
  { key: 'Mouths', label: 'Mouth', def: { w: 0.42, anchor: 'center', cy: 0.28 } },
  { key: 'Deco',   label: 'Deco',  def: { w: 0.6,  anchor: 'bottom', cy: -0.36 } },
]

// x, y: centre as a fraction of the canvas; w: width as a fraction of the canvas;
// ar: the SVG's height/width.
interface Placed { file: string; x: number; y: number; w: number; ar: number; rot: number; flip: boolean }
interface Saved { parts: Record<string, Placed | null>; order: string[]; active: string | null }

const imgCache = new Map<string, Promise<{ img: HTMLImageElement; ar: number }>>()

// Each SVG is loaded on its own (blob URL) so the identical `.cls-N` style
// blocks in different files can't collide.
function loadPart(cat: string, file: string): Promise<{ img: HTMLImageElement; ar: number }> {
  const url = `${ASSET_BASE}${cat}/${file}`
  let p = imgCache.get(url)
  if (!p) {
    p = (async () => {
      const txt = await (await fetch(url)).text()
      const m = txt.match(/viewBox="[\d.-]+ [\d.-]+ ([\d.]+) ([\d.]+)"/)
      if (!m) throw new Error(`${file}: no viewBox`)
      const img = new Image()
      img.src = URL.createObjectURL(new Blob([txt], { type: 'image/svg+xml' }))
      await img.decode()
      return { img, ar: +m[2] / +m[1] }
    })()
    imgCache.set(url, p)
  }
  return p
}

async function loadIndex(): Promise<Record<string, string[]>> {
  try {
    const r = await fetch(`${ASSET_BASE}index.json`)
    if (!r.ok) return {}
    return (await r.json()).parts ?? {}
  } catch {
    return {}
  }
}

const partLabel = (file: string): string => file.replace(/\.svg$/i, '')

// Paints the face (background + parts, back to front) onto a SIZE x SIZE canvas.
async function paintFace(g: CanvasRenderingContext2D, saved: Saved, highlight: string | null): Promise<void> {
  g.fillStyle = BG
  g.fillRect(0, 0, SIZE, SIZE)
  for (const key of saved.order) {
    const p = saved.parts[key]
    if (!p) continue
    const { img } = await loadPart(key, p.file)
    const w = p.w * SIZE
    g.save()
    g.translate(p.x * SIZE, p.y * SIZE)
    g.rotate((p.rot * Math.PI) / 180)
    g.scale(p.flip ? -1 : 1, 1)
    g.drawImage(img, -w / 2, -(w * p.ar) / 2, w, w * p.ar)
    g.restore()
  }
  const a = highlight ? saved.parts[highlight] : null
  if (a) {
    const w = a.w * SIZE
    g.save()
    g.translate(a.x * SIZE, a.y * SIZE)
    g.rotate((a.rot * Math.PI) / 180)
    g.strokeStyle = '#ee5da2'
    g.lineWidth = 3
    g.setLineDash([10, 6])
    g.strokeRect(-w / 2, -(w * a.ar) / 2, w, w * a.ar)
    g.restore()
  }
}

// The face centred on a label-sized canvas, same background.
async function renderForPrinter(printer: PrinterInfo, saved: Saved): Promise<HTMLCanvasElement> {
  const wPx = Math.round((printer.label.width / 25.4) * printer.dpi)
  const hPx = printer.label.length > 0 ? Math.round((printer.label.length / 25.4) * printer.dpi) : wPx
  const face = document.createElement('canvas')
  face.width = face.height = SIZE
  await paintFace(face.getContext('2d')!, saved, null)
  const out = document.createElement('canvas')
  out.width = wPx
  out.height = hPx
  const g = out.getContext('2d')!
  g.fillStyle = BG
  g.fillRect(0, 0, wPx, hPx)
  // Round labels lose their corners, so keep a margin there.
  const side = Math.min(wPx, hPx) * (printer.label.isRound ? 0.8 : 1)
  g.drawImage(face, (wPx - side) / 2, (hPx - side) / 2, side, side)
  return out
}

export function buildCitizenTab(): HTMLElement {
  const saved: Saved = { parts: {}, order: CATS.map(c => c.key), active: null }
  for (const c of CATS) saved.parts[c.key] = null
  let index: Record<string, string[]> = {}

  // ── Printer picker (same behaviour as the Nametag tab) ──
  let printers = state.printers
  let selectedIndex = printers[0]?.index ?? -1
  const printerSel = el('select', { class: 'printer-select' }) as HTMLSelectElement
  const renderPrinterOptions = (): void => {
    printerSel.innerHTML = ''
    if (!printers.length) {
      printerSel.append(el('option', { value: '-1' }, '(no printers configured)'))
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
  printerSel.addEventListener('change', () => { selectedIndex = parseInt(printerSel.value) })
  const unsubscribe = api.subscribePrinters(next => {
    const currentName = printers.find(p => p.index === selectedIndex)?.name ?? ''
    printers = next
    selectedIndex = (next.find(p => p.name === currentName) ?? next[0])?.index ?? -1
    renderPrinterOptions()
  })
  window.addEventListener('beforeunload', () => unsubscribe(), { once: true })

  // ── Canvas ──
  const canvas = el('canvas', { class: 'preview-canvas citizen-canvas', tabindex: '0' }) as HTMLCanvasElement
  canvas.width = canvas.height = SIZE
  const g = canvas.getContext('2d')!
  let painting = false
  let again = false
  async function repaint(): Promise<void> {
    if (painting) { again = true; return }
    painting = true
    try { await paintFace(g, saved, saved.active) } catch (e) { console.warn('Citizen paint failed:', e) }
    painting = false
    if (again) { again = false; void repaint() }
  }

  function persist(): void {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(saved)) } catch { /* private mode etc. */ }
  }
  function restore(): void {
    try {
      const d = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as Saved | null
      if (!d) return
      for (const c of CATS) { // drop parts whose SVG no longer exists
        const p = d.parts?.[c.key]
        saved.parts[c.key] = p && (index[c.key] ?? []).includes(p.file) ? p : null
      }
      if (Array.isArray(d.order) && CATS.every(c => d.order.includes(c.key))) saved.order = d.order
      saved.active = d.active && saved.parts[d.active] ? d.active : null
    } catch { /* ignore a corrupt save */ }
  }

  // Fresh part: head-sized reference box centred on the canvas.
  async function place(cat: Category, file: string): Promise<void> {
    const { ar } = await loadPart(cat.key, file)
    const prev = saved.parts[cat.key]
    const d = cat.def
    const HW = SIZE * 0.4
    const HH = HW * 0.78
    const w = d.w ? HW * d.w : (HH * (d.h ?? 0.3)) / ar
    const h = w * ar
    const y0 = SIZE / 2 + d.cy * HH
    const top = d.anchor === 'top' ? y0 : d.anchor === 'bottom' ? y0 - h : y0 - h / 2
    // Swapping a part keeps the position, size and rotation you set.
    saved.parts[cat.key] = prev
      ? { ...prev, file, ar }
      : { file, ar, x: 0.5, y: (top + h / 2) / SIZE, w: w / SIZE, rot: 0, flip: false }
  }

  // ── Part pickers ──
  const partSelects = new Map<string, HTMLSelectElement>()
  const partRows = new Map<string, HTMLElement>()
  const partsBox = el('div', { class: 'citizen-parts' })
  function buildPickers(): void {
    partsBox.innerHTML = ''
    for (const c of CATS) {
      const sel = el('select') as HTMLSelectElement
      sel.append(el('option', { value: '' }, 'none'))
      for (const f of index[c.key] ?? []) sel.append(el('option', { value: f }, partLabel(f)))
      sel.addEventListener('change', async () => {
        if (!sel.value) {
          saved.parts[c.key] = null
          if (saved.active === c.key) saved.active = null
        } else {
          await place(c, sel.value)
          saved.active = c.key
        }
        syncUI()
        persist()
        void repaint()
      })
      const label = el('label', {}, c.label)
      label.addEventListener('click', () => {
        if (saved.parts[c.key]) { saved.active = c.key; syncUI(); void repaint() }
      })
      const row = el('div', { class: 'select-row citizen-part-row' }, label, sel)
      partSelects.set(c.key, sel)
      partRows.set(c.key, row)
      partsBox.append(row)
    }
  }

  // ── Selected-part controls ──
  const active = (): Placed | null => (saved.active ? saved.parts[saved.active] : null)
  const edit = (fn: (p: Placed, v: number) => void) => (v: number): void => {
    const p = active()
    if (!p) return
    fn(p, v)
    persist()
    void repaint()
  }
  const xRow = slider('X (%)', 0, 100, 0.5, 50, edit((p, v) => { p.x = v / 100 }))
  const yRow = slider('Y (%)', 0, 100, 0.5, 50, edit((p, v) => { p.y = v / 100 }))
  const sRow = slider('Scale (%)', 2, 100, 0.5, 30, edit((p, v) => { p.w = v / 100 }))
  const rRow = slider('Rotate (°)', -180, 180, 1, 0, edit((p, v) => { p.rot = v }))
  const flipRow = toggle('Flip', false, v => { const p = active(); if (p) { p.flip = v; persist(); void repaint() } })
  const flipInput = flipRow.querySelector('input') as HTMLInputElement
  const selTitle = el('p', { class: 'citizen-selected' }, 'Click a part on the canvas, or its name above.')

  function reorder(d: number): void {
    const k = saved.order.indexOf(saved.active ?? '')
    const j = k + d
    if (k < 0 || j < 0 || j >= saved.order.length) return
    ;[saved.order[k], saved.order[j]] = [saved.order[j], saved.order[k]]
    persist()
    void repaint()
  }
  const forwardBtn = btn('Forward', 'btn', () => reorder(1))
  const backwardBtn = btn('Backward', 'btn', () => reorder(-1))
  const resetBtn = btn('Reset part', 'btn', async () => {
    const c = CATS.find(x => x.key === saved.active)
    const p = active()
    if (!c || !p) return
    saved.parts[c.key] = null // drop the override so place() uses the defaults
    await place(c, p.file)
    syncUI(); persist(); void repaint()
  })
  const controlsBox = el('div', {}, selTitle, xRow, yRow, sRow, rRow, flipRow,
    el('div', { class: 'citizen-btn-row' }, forwardBtn, backwardBtn, resetBtn))

  function syncUI(): void {
    for (const c of CATS) {
      partSelects.get(c.key)!.value = saved.parts[c.key]?.file ?? ''
      partRows.get(c.key)!.classList.toggle('citizen-part-active', saved.active === c.key)
    }
    const p = active()
    controlsBox.classList.toggle('citizen-disabled', !p)
    selTitle.textContent = p ? `Selected: ${CATS.find(c => c.key === saved.active)!.label}` : 'Click a part on the canvas, or its name above.'
    if (!p) return
    resetSlider(xRow, +(p.x * 100).toFixed(1))
    resetSlider(yRow, +(p.y * 100).toFixed(1))
    resetSlider(sRow, +(p.w * 100).toFixed(1))
    resetSlider(rRow, Math.round(p.rot))
    flipInput.checked = p.flip
  }

  // ── Canvas interaction: click selects, drag moves, wheel scales / rotates ──
  const toCanvas = (e: MouseEvent | PointerEvent): { x: number; y: number } => {
    const r = canvas.getBoundingClientRect()
    return { x: ((e.clientX - r.left) * SIZE) / r.width, y: ((e.clientY - r.top) * SIZE) / r.height }
  }
  function hit(pt: { x: number; y: number }): string | null {
    for (let k = saved.order.length - 1; k >= 0; k--) {
      const key = saved.order[k]
      const p = saved.parts[key]
      if (!p) continue
      const dx = pt.x - p.x * SIZE
      const dy = pt.y - p.y * SIZE
      const r = (-p.rot * Math.PI) / 180
      const lx = dx * Math.cos(r) - dy * Math.sin(r)
      const ly = dx * Math.sin(r) + dy * Math.cos(r)
      const w = p.w * SIZE
      if (Math.abs(lx) <= w / 2 && Math.abs(ly) <= (w * p.ar) / 2) return key
    }
    return null
  }
  let drag: { dx: number; dy: number } | null = null
  canvas.addEventListener('pointerdown', e => {
    const pt = toCanvas(e)
    saved.active = hit(pt)
    syncUI()
    void repaint()
    const p = active()
    if (!p) return
    drag = { dx: pt.x - p.x * SIZE, dy: pt.y - p.y * SIZE }
    canvas.setPointerCapture(e.pointerId)
    canvas.focus()
  })
  canvas.addEventListener('pointermove', e => {
    const p = active()
    if (!drag || !p) return
    const pt = toCanvas(e)
    p.x = Math.min(1, Math.max(0, (pt.x - drag.dx) / SIZE))
    p.y = Math.min(1, Math.max(0, (pt.y - drag.dy) / SIZE))
    syncUI()
    void repaint()
  })
  const endDrag = (): void => { if (drag) { drag = null; persist() } }
  canvas.addEventListener('pointerup', endDrag)
  canvas.addEventListener('pointercancel', endDrag)
  canvas.addEventListener('wheel', e => {
    const p = active()
    if (!p) return
    e.preventDefault()
    if (e.shiftKey) p.rot = Math.round(((p.rot + (e.deltaY < 0 ? 5 : -5) + 540) % 360) - 180)
    else p.w = Math.min(1, Math.max(0.02, p.w * (e.deltaY < 0 ? 1.05 : 1 / 1.05)))
    syncUI(); persist(); void repaint()
  }, { passive: false })
  canvas.addEventListener('keydown', e => {
    const p = active()
    if (!p) return
    const step = e.shiftKey ? 0.01 : 0.002
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }
    if (moves[e.key]) { p.x += moves[e.key][0]; p.y += moves[e.key][1] }
    else if (e.key === 'Delete' || e.key === 'Backspace') { saved.parts[saved.active!] = null; saved.active = null }
    else return
    e.preventDefault()
    syncUI(); persist(); void repaint()
  })

  // ── Status + actions ──
  const statusEl = el('div', { class: 'status-msg hidden' })
  let statusTimer: number | null = null
  function showStatus(msg: string, ok: boolean, autoDismissMs = 3500): void {
    if (statusTimer !== null) clearTimeout(statusTimer)
    statusEl.textContent = msg
    statusEl.className = 'status-msg ' + (ok ? 'status-ok' : 'status-err')
    if (autoDismissMs > 0) statusTimer = window.setTimeout(() => statusEl.classList.add('hidden'), autoDismissMs)
  }
  const hasParts = (): boolean => Object.values(saved.parts).some(Boolean)

  const printBtn = btn('Print citizen', 'btn btn-primary btn-large', async () => {
    const printer = printers.find(p => p.index === selectedIndex)
    if (!printer) { showStatus('Select a printer.', false); return }
    if (!hasParts()) { showStatus('Pick at least one part.', false); return }
    printBtn.disabled = true
    try {
      const rendered = await renderForPrinter(printer, saved)
      await api.printImage(printer.index, rendered.toDataURL('image/png'))
      await api.recordPrint('none', printer.index)
      showStatus('Citizen sent!', true)
    } catch (e) {
      showStatus('Print error: ' + (e instanceof Error ? e.message : String(e)), false, 0)
    } finally {
      printBtn.disabled = false
    }
  })
  const downloadBtn = btn('Download PNG', 'btn', async () => {
    const out = document.createElement('canvas')
    out.width = out.height = SIZE
    await paintFace(out.getContext('2d')!, saved, null) // no selection outline
    el('a', { download: 'citizen.png', href: out.toDataURL('image/png') }).click()
  })
  const clearBtn = btn('Clear all', 'btn', () => {
    for (const c of CATS) saved.parts[c.key] = null
    saved.active = null
    syncUI(); persist(); void repaint()
  })

  // Parts come from the generated index.json, so the lists fill in async.
  void loadIndex().then(idx => {
    index = idx
    buildPickers()
    restore()
    syncUI()
    void repaint()
  })
  void repaint() // background-only canvas until the parts load

  return el('div', { class: 'tab-content' },
    el('div', { class: 'printer-row' }, printerSel, downloadBtn, printBtn),
    statusEl,
    el('hr', {}),
    el('div', { class: 'main-grid' },
      el('div', { class: 'preview-col' },
        el('div', { class: 'preview-wrap' }, canvas),
        el('p', { class: 'citizen-hint' }, 'Click a part to select · drag to move · wheel to scale · Shift+wheel to rotate · arrow keys nudge · Delete removes it.'),
      ),
      el('div', { class: 'controls-col controls-col-single' },
        section('Parts', partsBox, clearBtn),
        section('Selected part', controlsBox),
      ),
    ),
  )
}
