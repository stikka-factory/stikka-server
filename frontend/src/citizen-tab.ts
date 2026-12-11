// 40c3 Citizen tab: build a face by hand from the part SVGs in
// public/assets/Citizen_Creator_Assets/<Category>/. Each category takes zero or one part,
// and every part can be moved, scaled, rotated and flipped on a canvas. The
// result goes to the Label tab ("Send to Label") for dithering, text and printing.

import { floydSteinbergDither } from './editor'
import { el, btn, slider, resetSlider, section } from './dom-helpers'
import { hexOf } from './theme-colors'

const ASSET_BASE = `${import.meta.env.BASE_URL}assets/Citizen_Creator_Assets/`
const BG_DEFAULT_PCT = 8 // near-black: the parts are drawn for a dark background
// Background gray at `pct` percent: 0 = #000000, 100 = #ffffff.
const bgColor = (pct: number): string => {
  const v = Math.round((Math.min(100, Math.max(0, pct)) * 255) / 100)
  return `rgb(${v},${v},${v})`
}
const SIZE = 1000 // square working canvas
const STORE_KEY = 'citizen40c3-v2'

// Categories are the sub-folders listed in index.json. The ones below get a
// draw position and a default placement; unknown folders are appended on top,
// centred. Offsets are in SVG units from the centre of a nominal head, and
// every part keeps its natural size (the assets share one scale).
interface Category {
  key: string
  label: string
  def: { anchor: 'top' | 'center' | 'bottom'; cy: number }
  noneChance: number // how often Random leaves this category empty
}
// Insertion order = default layer order, bottom (0) to top (8).
const KNOWN: Record<string, { def: Category['def']; noneChance: number }> = {
  Body:      { def: { anchor: 'top',    cy: 380 },  noneChance: 0 },
  Deco_Body: { def: { anchor: 'center', cy: 620 },  noneChance: 0.6 },
  Head:      { def: { anchor: 'center', cy: 0 },    noneChance: 0 },
  Mouth:     { def: { anchor: 'center', cy: 230 },  noneChance: 0 },
  Nose:      { def: { anchor: 'center', cy: 80 },   noneChance: 0.15 },
  Eyes:      { def: { anchor: 'center', cy: -60 },  noneChance: 0 },
  Hair:      { def: { anchor: 'center', cy: -80 },  noneChance: 0.3 },
  Hat:       { def: { anchor: 'bottom', cy: -300 }, noneChance: 0.6 },
  Deco_Head: { def: { anchor: 'center', cy: -60 },  noneChance: 0.5 },
}
const KNOWN_ORDER = Object.keys(KNOWN)
const UNIT = (SIZE * 0.4) / 900 // canvas px per SVG unit (a head is ~900 units wide)

// Filled from index.json once it has loaded.
const CATS: Category[] = []
function buildCategories(index: Record<string, string[]>): void {
  const keys = Object.keys(index).filter(k => index[k].length > 0)
  keys.sort((a, b) => {
    const ia = KNOWN_ORDER.indexOf(a), ib = KNOWN_ORDER.indexOf(b)
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b)
  })
  CATS.length = 0
  for (const key of keys) {
    const k = KNOWN[key]
    CATS.push({ key, label: key.replace(/_/g, ' '), def: k?.def ?? { anchor: 'center', cy: 0 }, noneChance: k?.noneChance ?? 0.5 })
  }
}

// x, y: centre as a fraction of the canvas; w: width as a fraction of the canvas;
// ar: the SVG's height/width.
interface Placed { file: string; x: number; y: number; w: number; ar: number; rot: number; flip: boolean }
// Per category (so it survives swapping the part), what a part is drawn as:
// outlined: lines only (every shape filled with the background, so upper
//   parts still cover lower ones); blackFilled: with outlined, the black
//   shapes keep their fill; bw: black stays black, every other colour white.
// line: the outlines' width in canvas px at a part's natural size.
// outline: the earlier all-parts switch, read once.
interface Saved {
  parts: Record<string, Placed | null>; order: string[]; active: string | null; gray?: number
  outlined?: Record<string, boolean>; blackFilled?: Record<string, boolean>; bw?: Record<string, boolean>
  color?: Record<string, string> // palette id (PART_COLORS); unset = primary, as drawn
  line?: number; outline?: boolean
}
const LINE_DEFAULT = 4

// Part colours: the theme palette's Primary and Additional 02-07. Primary is
// the assets' own green, so it leaves a part as drawn.
const PART_COLORS = ['primary', 'additional-02', 'additional-03', 'additional-04', 'additional-05', 'additional-06', 'additional-07']
// The assets' green and its bright tint (Primary and Neutral in the palette).
const ASSET_GREEN = /#75b5?4b/i
const ASSET_BRIGHT = /#dfeed5/i
// The bright tint of a colour: mixed with white the way Neutral is with Primary.
function brighter(hex: string): string {
  const h = hex.replace('#', '')
  return '#' + [0, 2, 4].map(i => {
    const c = parseInt(h.slice(i, i + 2), 16)
    return Math.round(c + (255 - c) * 0.77).toString(16).padStart(2, '0')
  }).join('')
}

// pad: extra SVG units added around the viewBox on every side (outline mode,
// so lines on the edge aren't cut off).
interface Part { img: HTMLImageElement; ar: number; vw: number; pad: number }
// How a part's SVG is restyled. color: replaces the green (and its bright
// tint with a brighter version), null = as drawn; fill/line: outline mode's
// fill and line colours; width: its line width in SVG units.
interface PartStyle { mode: 'outline' | 'bw' | 'color'; keepBlack: boolean; color: string | null; fill: string; line: string; width: number }

const imgCache = new Map<string, Promise<Part>>()
// Restyled versions, keyed by style + URL. Emptied when the shared colours or
// line width change (the background slider does), so it doesn't pile up.
let styledCache = new Map<string, Promise<Part>>()
let styledShared = ''

// The assets' "black" (#031202, #000d00) and anything else this dark.
function isDark(hex: string): boolean {
  let h = hex.replace('#', '')
  if (h.length <= 4) h = h.split('').map(c => c + c).join('')
  const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16))
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.25
}

// The assets style everything through .cls-N classes, so rewriting their
// colours (plus a rule for unstyled shapes) covers it. "fill: none" shapes
// (lines) stay unfilled.
function styleSVG(txt: string, o: PartStyle): string {
  const color = /(fill|stroke):\s*(#[0-9a-fA-F]{3,8})/g
  if (o.color) {
    const tint = brighter(o.color)
    txt = txt.replace(color, (m, prop: string, hex: string) =>
      ASSET_GREEN.test(hex) ? `${prop}: ${o.color}` : ASSET_BRIGHT.test(hex) ? `${prop}: ${tint}` : m)
  }
  if (o.mode === 'color') return txt
  if (o.mode === 'bw') {
    return txt.replace(color, (_m, prop: string, hex: string) => `${prop}: ${isDark(hex) ? '#000000' : '#ffffff'}`)
  }
  // Outline: every shape filled with the background and stroked with the line
  // colour; with keepBlack, black shapes keep their own fill.
  const shapes = 'path,polygon,polyline,rect,circle,ellipse,line'
  return txt
    .replace(color, (_m, prop: string, hex: string) =>
      prop === 'stroke' ? `stroke: ${o.line}` : `fill: ${o.keepBlack && isDark(hex) ? hex : o.fill}`)
    .replace(/stroke-width:\s*[\d.]+(px)?/g, `stroke-width: ${o.width}px`)
    .replace(/viewBox="([\d.-]+) ([\d.-]+) ([\d.]+) ([\d.]+)"/, (_m, x, y, w, h) =>
      `viewBox="${+x - o.width} ${+y - o.width} ${+w + 2 * o.width} ${+h + 2 * o.width}"`)
    .replace(/(<svg[^>]*>)/, `$1<style>${shapes}{fill:${o.fill};stroke:${o.line};stroke-width:${o.width}px;stroke-linejoin:round;stroke-linecap:round}</style>`)
}

// Each SVG is loaded on its own (blob URL) so the identical `.cls-N` style
// blocks in different files can't collide.
function loadPart(cat: string, file: string, style: PartStyle | null = null): Promise<Part> {
  const url = `${ASSET_BASE}${cat}/${file}`
  let key = url
  let cache = imgCache
  if (style) {
    const shared = `${style.fill}|${style.line}|${style.width}`
    if (shared !== styledShared) {
      for (const old of styledCache.values()) void old.then(o => URL.revokeObjectURL(o.img.src), () => {})
      styledCache = new Map()
      styledShared = shared
    }
    key = `${style.mode}|${style.keepBlack}|${style.color}|${url}`
    cache = styledCache
  }
  let p = cache.get(key)
  if (!p) {
    p = (async () => {
      const txt = await (await fetch(url)).text()
      const m = txt.match(/viewBox="[\d.-]+ [\d.-]+ ([\d.]+) ([\d.]+)"/)
      if (!m) throw new Error(`${file}: no viewBox`)
      const img = new Image()
      img.src = URL.createObjectURL(new Blob([style ? styleSVG(txt, style) : txt], { type: 'image/svg+xml' }))
      await img.decode()
      return { img, ar: +m[2] / +m[1], vw: +m[1], pad: style?.mode === 'outline' ? style.width : 0 }
    })()
    cache.set(key, p)
  }
  return p
}

// How the part in category `key` is drawn, or null for as-is. Outline lines
// are white on a dark background, black on a light one.
function partStyle(saved: Saved, key: string): PartStyle | null {
  const outline = Boolean(saved.outlined?.[key])
  const bw = Boolean(saved.bw?.[key])
  const colorId = saved.color?.[key]
  const color = colorId && colorId !== 'primary' ? hexOf(colorId) : null
  if (!outline && !bw && !color) return null
  const gray = saved.gray ?? BG_DEFAULT_PCT
  return {
    mode: outline ? 'outline' : bw ? 'bw' : 'color',
    keepBlack: outline && Boolean(saved.blackFilled?.[key]),
    color,
    fill: bgColor(gray),
    line: gray < 50 ? '#ffffff' : '#000000',
    width: +((saved.line ?? LINE_DEFAULT) / UNIT).toFixed(1),
  }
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

// "Body_Cape.svg" -> "Cape", "DecoBody_Agent_DECKT.svg" -> "Agent DECKT", "Eyes3.svg" -> "Eyes 3"
const partLabel = (file: string): string =>
  file.replace(/\.svg$/i, '').replace(/^[A-Za-z]+_/, '').replace(/_/g, ' ').replace(/([A-Za-z])(\d+)$/, '$1 $2')

// Paints the face (background + parts, back to front) onto a SIZE x SIZE canvas.
async function paintFace(g: CanvasRenderingContext2D, saved: Saved, highlight: string | null): Promise<void> {
  g.fillStyle = bgColor(saved.gray ?? BG_DEFAULT_PCT)
  g.fillRect(0, 0, SIZE, SIZE)
  for (const key of saved.order) {
    const p = saved.parts[key]
    if (!p) continue
    const { img, vw, pad } = await loadPart(key, p.file, partStyle(saved, key))
    const w = p.w * SIZE
    const padPx = (pad * w) / vw // the outline version's extra margin, in canvas px
    g.save()
    g.translate(p.x * SIZE, p.y * SIZE)
    g.rotate((p.rot * Math.PI) / 180)
    g.scale(p.flip ? -1 : 1, 1)
    g.drawImage(img, -w / 2 - padPx, -(w * p.ar) / 2 - padPx, w + 2 * padPx, w * p.ar + 2 * padPx)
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

// A swatch button that opens a row of colour squares (PART_COLORS). A native
// <select> can't show colours in every browser.
interface ColorPicker { el: HTMLElement; set: (id: string, dim: boolean) => void }
function colorPicker(partName: string, onPick: (id: string) => void): ColorPicker {
  const swatch = (id: string): HTMLElement => {
    const sw = el('span', { class: 'citizen-swatch' })
    sw.style.background = hexOf(id)
    return sw
  }
  const button = el('button', { type: 'button', class: 'citizen-swatch-btn', title: `${partName}: colour`, 'aria-haspopup': 'true', 'aria-expanded': 'false' }, swatch('primary'))
  const pop = el('div', { class: 'citizen-swatch-pop hidden', role: 'menu' })
  const close = (): void => {
    pop.classList.add('hidden')
    button.setAttribute('aria-expanded', 'false')
    document.removeEventListener('pointerdown', outside, true)
    document.removeEventListener('keydown', onKey, true)
  }
  const outside = (e: Event): void => { if (!wrap.contains(e.target as Node)) close() }
  const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { close(); button.focus() } }
  for (const id of PART_COLORS) {
    const name = id === 'primary' ? 'Primary (as drawn)' : id.replace('additional-', 'Additional ')
    const b = el('button', { type: 'button', class: 'citizen-swatch-opt', title: name, 'aria-label': name, role: 'menuitem' }, swatch(id))
    b.addEventListener('click', () => { close(); onPick(id) })
    pop.append(b)
  }
  button.addEventListener('click', () => {
    if (!pop.classList.contains('hidden')) { close(); return }
    pop.classList.remove('hidden')
    button.setAttribute('aria-expanded', 'true')
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', onKey, true)
    ;(pop.querySelector('.citizen-swatch-opt-current') as HTMLElement | null ?? pop.firstElementChild as HTMLElement | null)?.focus()
  })
  const wrap = el('div', { class: 'citizen-swatch-wrap' }, button, pop)
  return {
    el: wrap,
    set(id, dim) {
      button.replaceChildren(swatch(id))
      button.classList.toggle('citizen-swatch-dim', dim)
      ;[...pop.children].forEach((b, i) => b.classList.toggle('citizen-swatch-opt-current', PART_COLORS[i] === id))
    },
  }
}

// `onSendToLabel` receives the finished face as a PNG data URL.
export function buildCitizenTab(onSendToLabel: (dataURL: string) => void): HTMLElement {
  const saved: Saved = { parts: {}, order: [], active: null }
  let index: Record<string, string[]> = {}

  // ── Canvas ──
  const canvas = el('canvas', { class: 'preview-canvas citizen-canvas', tabindex: '0' }) as HTMLCanvasElement
  canvas.width = canvas.height = SIZE
  const g = canvas.getContext('2d')!
  let painting = false
  let previewing = false
  let again = false
  async function repaint(): Promise<void> {
    if (painting) { again = true; return }
    painting = true
    try {
      await paintFace(g, saved, previewing ? null : saved.active)
      if (previewing) {
        // Same 1-bit conversion the Label tab prints with.
        const img = g.getImageData(0, 0, SIZE, SIZE)
        floydSteinbergDither(img.data, SIZE, SIZE)
        g.putImageData(img, 0, 0)
      }
    } catch (e) { console.warn('Citizen paint failed:', e) }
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
      if (typeof d.gray === 'number') saved.gray = d.gray
      saved.outlined = {}; saved.blackFilled = {}; saved.bw = {}; saved.color = {}
      for (const c of CATS) {
        const col = d.color?.[c.key]
        if (col && col !== 'primary' && PART_COLORS.includes(col)) saved.color[c.key] = col
        if (d.outlined?.[c.key] === true || d.outline === true) saved.outlined[c.key] = true
        if (d.blackFilled?.[c.key] === true) saved.blackFilled[c.key] = true
        if (d.bw?.[c.key] === true && !saved.outlined[c.key]) saved.bw[c.key] = true
      }
      if (typeof d.line === 'number') saved.line = d.line
    } catch { /* ignore a corrupt save */ }
  }

  // Fresh part: head-sized reference box centred on the canvas.
  async function place(cat: Category, file: string): Promise<void> {
    const { ar, vw } = await loadPart(cat.key, file)
    const prev = saved.parts[cat.key]
    const w = vw * UNIT // natural size: the assets share one scale
    const h = w * ar
    const y0 = SIZE * 0.42 + cat.def.cy * UNIT // head sits a bit high so the body fits
    const top = cat.def.anchor === 'top' ? y0 : cat.def.anchor === 'bottom' ? y0 - h : y0 - h / 2
    // Swapping a part keeps the position, size and rotation you set.
    saved.parts[cat.key] = prev
      ? { ...prev, file, ar }
      : { file, ar, x: 0.5, y: (top + h / 2) / SIZE, w: w / SIZE, rot: 0, flip: false }
  }

  // ── Part pickers ──
  const partSelects = new Map<string, HTMLSelectElement>()
  const partRows = new Map<string, HTMLElement>()
  // Per-part drawing options (see Saved): outline, black filled, black and white.
  type Opt = 'outlined' | 'blackFilled' | 'bw'
  const optInputs = new Map<string, Record<Opt, HTMLInputElement>>()
  const colorPickers = new Map<string, ColorPicker>()
  const setOpt = (key: string, opt: Opt, on: boolean): void => {
    const m = { ...saved[opt] }
    if (on) m[key] = true
    else delete m[key]
    saved[opt] = m
  }
  const partsBox = el('div', { class: 'citizen-parts' })
  function buildPickers(): void {
    partsBox.innerHTML = ''
    partsBox.append(el('div', { class: 'select-row citizen-row citizen-parts-head' }, el('span'), el('span'),
      el('span', { title: 'Colour of the green parts' }, 'Colour'),
      el('span', { title: 'Outlines only' }, 'Outline'),
      el('span', { title: 'With Outline: black shapes stay filled' }, 'Black'),
      el('span', { title: 'Black stays black, every other colour turns white' }, 'B/W')))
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
      // For this category (Head, Eyes, ...), whatever part is picked.
      const box = (opt: Opt, title: string): HTMLInputElement => {
        const input = el('input', { type: 'checkbox', title, 'aria-label': `${c.label}: ${title}` }) as HTMLInputElement
        input.addEventListener('change', () => {
          setOpt(c.key, opt, input.checked)
          // Outline and B/W are two different drawings: one at a time.
          if (input.checked && opt === 'outlined') setOpt(c.key, 'bw', false)
          if (input.checked && opt === 'bw') setOpt(c.key, 'outlined', false)
          // Black filled only means something with Outline: switch it on too.
          if (input.checked && opt === 'blackFilled') { setOpt(c.key, 'outlined', true); setOpt(c.key, 'bw', false) }
          syncOutline(); persist(); void repaint()
        })
        return input
      }
      const opts = {
        outlined: box('outlined', 'Outlines only'),
        blackFilled: box('blackFilled', 'Outlines, black shapes filled'),
        bw: box('bw', 'Black and white'),
      }
      optInputs.set(c.key, opts)
      const picker = colorPicker(c.label, id => {
        const m = { ...saved.color }
        if (id === 'primary') delete m[c.key]
        else m[c.key] = id
        saved.color = m
        syncOutline(); persist(); void repaint()
      })
      colorPickers.set(c.key, picker)
      const row = el('div', { class: 'select-row citizen-row citizen-part-row' }, label, sel, picker.el, opts.outlined, opts.blackFilled, opts.bw)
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
  // Same label | control | value grid as the sliders, so every row lines up.
  const flipInput = el('input', { type: 'checkbox', id: 'citizen-flip' }) as HTMLInputElement
  flipInput.addEventListener('change', () => { const p = active(); if (p) { p.flip = flipInput.checked; persist(); void repaint() } })
  const flipRow = el('div', { class: 'citizen-row' }, el('label', { for: 'citizen-flip', class: 'slider-label' }, 'Flip'), flipInput)
  const selTitle = el('p', { class: 'citizen-selected' }, 'Click a part on the canvas, or its name above.')

  // Layer order = draw order, back to front. to: 'back' | 'down' | 'up' | 'front'.
  function moveLayer(to: 'back' | 'down' | 'up' | 'front'): void {
    const key = saved.active
    const k = key ? saved.order.indexOf(key) : -1
    if (!key || k < 0) return
    const last = saved.order.length - 1
    const j = to === 'back' ? 0 : to === 'front' ? last : Math.min(last, Math.max(0, k + (to === 'up' ? 1 : -1)))
    if (j === k) return
    saved.order.splice(k, 1)
    saved.order.splice(j, 0, key)
    persist()
    void repaint()
  }
  const layerBtn = (label: string, title: string, to: Parameters<typeof moveLayer>[0]): HTMLButtonElement => {
    const b = btn(label, 'btn btn-outline btn-small', () => moveLayer(to))
    b.title = title
    return b
  }
  const layerRow = el('div', { class: 'citizen-row' },
    el('span', { class: 'slider-label' }, 'Layer'),
    el('div', { class: 'citizen-row-wide citizen-layer-btns' },
      layerBtn('Bottom', 'Send to bottom', 'back'),
      layerBtn('Down', 'One layer down', 'down'),
      layerBtn('Up', 'One layer up', 'up'),
      layerBtn('Top', 'Bring to top', 'front'),
    ),
  )
  const resetBtn = btn('Reset part', 'btn btn-outline', async () => {
    const c = CATS.find(x => x.key === saved.active)
    const p = active()
    if (!c || !p) return
    saved.parts[c.key] = null // drop the override so place() uses the defaults
    await place(c, p.file)
    syncUI(); persist(); void repaint()
  })
  const controlsBox = el('div', {}, selTitle, xRow, yRow, sRow, rRow, flipRow, layerRow,
    el('div', { class: 'btn-row' }, resetBtn))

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
  // Multitouch: one finger drags (as before); two fingers pinch to scale and
  // twist to rotate the selected part, mirroring wheel / Shift+wheel.
  const pointers = new Map<number, { x: number; y: number }>()
  let drag: { dx: number; dy: number } | null = null
  let pinch: { dist: number; angle: number; w: number; rot: number } | null = null
  const pinchStats = (): { dist: number; angle: number } | null => {
    const [a, b] = [...pointers.values()]
    if (!a || !b) return null
    const dx = b.x - a.x, dy = b.y - a.y
    return { dist: Math.hypot(dx, dy), angle: (Math.atan2(dy, dx) * 180) / Math.PI }
  }
  canvas.addEventListener('pointerdown', e => {
    if (previewing) return
    const pt = toCanvas(e)
    if (pointers.size === 0) {
      saved.active = hit(pt)
      syncUI()
      void repaint()
    }
    pointers.set(e.pointerId, pt)
    const p = active()
    if (!p) { pointers.delete(e.pointerId); return }
    canvas.setPointerCapture(e.pointerId)
    canvas.focus()
    if (pointers.size === 1) {
      drag = { dx: pt.x - p.x * SIZE, dy: pt.y - p.y * SIZE }
      pinch = null
    } else if (pointers.size === 2) {
      drag = null
      const stats = pinchStats()
      pinch = stats ? { dist: stats.dist, angle: stats.angle, w: p.w, rot: p.rot } : null
    }
  })
  canvas.addEventListener('pointermove', e => {
    if (!pointers.has(e.pointerId)) return
    const pt = toCanvas(e)
    pointers.set(e.pointerId, pt)
    const p = active()
    if (!p) return
    if (pinch && pointers.size >= 2) {
      const stats = pinchStats()
      if (stats && stats.dist > 0 && pinch.dist > 0) {
        p.w = Math.min(1, Math.max(0.02, pinch.w * (stats.dist / pinch.dist)))
        p.rot = ((pinch.rot + (stats.angle - pinch.angle) + 540) % 360) - 180
      }
      syncUI()
      void repaint()
    } else if (drag) {
      p.x = Math.min(1, Math.max(0, (pt.x - drag.dx) / SIZE))
      p.y = Math.min(1, Math.max(0, (pt.y - drag.dy) / SIZE))
      syncUI()
      void repaint()
    }
  })
  const endDrag = (e: PointerEvent): void => {
    pointers.delete(e.pointerId)
    if (pinch) { pinch = null; persist() }
    else if (drag) { drag = null; persist() }
    if (pointers.size === 1) {
      const p = active()
      const remaining = [...pointers.values()][0]
      if (p && remaining) drag = { dx: remaining.x - p.x * SIZE, dy: remaining.y - p.y * SIZE }
    }
  }
  canvas.addEventListener('pointerup', endDrag)
  canvas.addEventListener('pointercancel', endDrag)
  canvas.addEventListener('wheel', e => {
    const p = active()
    if (!p || previewing) return
    e.preventDefault()
    if (e.shiftKey) p.rot = Math.round(((p.rot + (e.deltaY < 0 ? 5 : -5) + 540) % 360) - 180)
    else p.w = Math.min(1, Math.max(0.02, p.w * (e.deltaY < 0 ? 1.05 : 1 / 1.05)))
    syncUI(); persist(); void repaint()
  }, { passive: false })
  canvas.addEventListener('keydown', e => {
    const p = active()
    if (!p || previewing) return
    const step = e.shiftKey ? 0.01 : 0.002
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }
    if (moves[e.key]) { p.x += moves[e.key][0]; p.y += moves[e.key][1] }
    else if (e.key === 'Delete' || e.key === 'Backspace') { saved.parts[saved.active!] = null; saved.active = null }
    else return
    e.preventDefault()
    syncUI(); persist(); void repaint()
  })

  // ── Actions ──
  const hasParts = (): boolean => Object.values(saved.parts).some(Boolean)
  // The face without the selection outline, as a PNG data URL.
  async function exportFace(): Promise<string> {
    const out = document.createElement('canvas')
    out.width = out.height = SIZE
    await paintFace(out.getContext('2d')!, saved, null)
    return out.toDataURL('image/png')
  }
  const statusEl = el('div', { class: 'status-msg hidden' })
  const sendBtn = btn('Send to Label', 'btn btn-primary btn-large', async () => {
    if (!hasParts()) {
      statusEl.textContent = 'Pick at least one part.'
      statusEl.className = 'status-msg status-err'
      return
    }
    statusEl.className = 'status-msg hidden'
    onSendToLabel(await exportFace())
  })
  const downloadBtn = btn('Download PNG', 'btn btn-outline btn-large', async () => {
    el('a', { download: 'citizen.png', href: await exportFace() }).click()
  })
  const clearBtn = btn('Clear all', 'btn btn-outline', () => {
    for (const c of CATS) saved.parts[c.key] = null
    saved.active = null
    syncUI(); persist(); void repaint()
  })

  // Random face: every category gets a random part (or none, per its noneChance),
  // placed at its default spot. The draw order and background are left alone.
  const randomBtn = btn('Random', 'btn btn-primary', async () => {
    randomBtn.disabled = true
    try {
      for (const c of CATS) {
        const files = index[c.key] ?? []
        saved.parts[c.key] = null
        if (!files.length || Math.random() < c.noneChance) continue
        await place(c, files[Math.floor(Math.random() * files.length)])
      }
      saved.active = null
      syncUI(); persist(); void repaint()
    } finally {
      randomBtn.disabled = false
    }
  })

  const bgRow = slider('Background', 0, 100, 1, saved.gray ?? BG_DEFAULT_PCT, v => {
    saved.gray = v
    persist()
    void repaint()
  })
  // Line width for the parts drawn as outlines (checkboxes next to the parts).
  const lineRow = slider('Line width', 1, 12, 0.5, saved.line ?? LINE_DEFAULT, v => {
    saved.line = v
    persist()
    void repaint()
  })
  function syncOutline(): void {
    for (const [key, inputs] of optInputs) {
      inputs.outlined.checked = Boolean(saved.outlined?.[key])
      inputs.blackFilled.checked = Boolean(saved.outlined?.[key] && saved.blackFilled?.[key])
      inputs.bw.checked = Boolean(saved.bw?.[key])
      // Outline and B/W don't show the colour: dim the picker then.
      colorPickers.get(key)?.set(saved.color?.[key] ?? 'primary', Boolean(saved.outlined?.[key] || saved.bw?.[key]))
    }
    lineRow.classList.toggle('hidden', !Object.values(saved.outlined ?? {}).some(Boolean))
    resetSlider(lineRow, saved.line ?? LINE_DEFAULT)
  }
  syncOutline()

  const previewBtn = btn('Preview', 'btn btn-outline btn-large', () => {
    previewing = !previewing
    previewBtn.textContent = previewing ? 'Edit' : 'Preview'
    canvas.style.pointerEvents = previewing ? 'none' : ''
    canvas.classList.toggle('citizen-previewing', previewing)
    void repaint()
  })

  // Parts come from the generated index.json, so the lists fill in async.
  void loadIndex().then(idx => {
    index = idx
    buildCategories(idx)
    saved.order = CATS.map(c => c.key)
    for (const c of CATS) saved.parts[c.key] = null
    buildPickers()
    restore()
    resetSlider(bgRow, saved.gray ?? BG_DEFAULT_PCT)
    syncOutline()
    syncUI()
    void repaint()
  })
  void repaint() // background-only canvas until the parts load

  return el('div', { class: 'tab-content' },
    el('div', { class: 'printer-row' }, previewBtn, downloadBtn, sendBtn),
    statusEl,
    el('hr', {}),
    el('div', { class: 'main-grid' },
      el('div', { class: 'preview-col' },
        el('div', { class: 'preview-wrap' }, canvas),
        bgRow,
        lineRow,
        el('p', { class: 'citizen-hint' }, 'Click a part to select · drag to move · wheel to scale · Shift+wheel to rotate · pinch to scale · twist two fingers to rotate · arrow keys nudge · Delete removes it.'),
      ),
      el('div', { class: 'controls-col controls-col-pair' },
        section('Parts', partsBox, el('div', { class: 'btn-row' }, randomBtn, clearBtn)),
        section('Selected part', controlsBox),
      ),
    ),
  )
}
