import * as api from './api'
import { state } from './app-state'
import { el, btn, section } from './dom-helpers'
import { followPrinterLink } from './printer-link'
import type { PrinterInfo } from './types'

// The ZPL tab. The template starts as the selected printer's own (Admin >
// Printers) or, without one, the site's default (Admin > Templates).
// Every $Name$ in it becomes an input field for a single label; with a CSV
// (first line = variable names) it prints one label per row instead, and the
// preview shows the first row. A template without variables is plain ZPL.
//
// A visitor's edits to a template are kept per printer in this browser, with
// the field values and the CSV. An unedited template isn't stored, so a new
// one from the admin reaches everyone who hasn't changed theirs.

const STORE_KEY = 'stikka.zpl'

interface Saved {
  templates: Record<string, string> // printer key -> edited template
  values: Record<string, string>    // lowercased variable name -> field value
  csv: string
}

function load(): Saved {
  const empty: Saved = { templates: {}, values: {}, csv: '' }
  try {
    const raw = localStorage.getItem(STORE_KEY)
    if (!raw) return empty
    const v = JSON.parse(raw) as Partial<Saved>
    const obj = (o: unknown): Record<string, string> =>
      o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).filter(([, x]) => typeof x === 'string')) as Record<string, string> : {}
    return { templates: obj(v.templates), values: obj(v.values), csv: typeof v.csv === 'string' ? v.csv : '' }
  } catch {
    return empty
  }
}

function persist(v: Saved): void {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(v)) } catch { /* private mode etc. */ }
}

// RFC 4180-ish CSV: quoted fields may hold the delimiter, newlines and "" for a
// quote. The delimiter is whichever of , ; or tab appears most in the header
// line (spreadsheets in many locales export with ;).
export function parseCSV(text: string): string[][] {
  text = text.replace(/^﻿/, '')
  const firstLine = text.split(/\r?\n/, 1)[0] ?? ''
  const count = (c: string) => firstLine.split(c).length - 1
  const delim = [',', ';', '\t'].reduce((best, c) => count(c) > count(best) ? c : best, ',')

  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++ } else quoted = false
      } else field += c
    } else if (c === '"' && field === '') {
      quoted = true
    } else if (c === delim) {
      row.push(field); field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field); field = ''
      rows.push(row); row = []
    } else field += c
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row) }
  // Drop blank lines (a trailing newline, empty lines between records).
  return rows.filter(r => r.some(f => f.trim() !== ''))
}

// $Name$: starts with a letter or _, so prices like "$5 ... $" don't count.
const VAR_RE = /\$([A-Za-z_][\w .-]{0,39})\$/g
const norm = (name: string): string => name.trim().toLowerCase()

export function templateVariables(template: string): string[] {
  const seen = new Map<string, string>()
  for (const m of template.matchAll(VAR_RE)) if (!seen.has(norm(m[1]))) seen.set(norm(m[1]), m[1].trim())
  return [...seen.values()]
}

// Variables are matched case-insensitively; unknown ones are left as they are.
export function fillTemplate(template: string, values: Map<string, string>): string {
  return template.replace(VAR_RE, (m, name: string) => values.get(norm(name)) ?? m)
}

function rowValues(headers: string[], row: string[]): Map<string, string> {
  return new Map(headers.map((h, i) => [norm(h), row[i] ?? '']))
}

const isZplCompatible = (type: string): boolean => {
  const t = type.toLowerCase()
  return t === 'zpl' || t === 'zebra'
}

export function buildZPLTab(): HTMLElement {
  const saved = load()
  const save = (): void => persist(saved)

  let zplPrinters = state.printers.filter(p => isZplCompatible(p.type))
  // `#<slug>` picks the printer here too, if it speaks ZPL (see printer-link.ts).
  const printerLink = followPrinterLink(() => {
    const linked = printerLink.take(zplPrinters)
    if (!linked) return
    selectedZPLIndex = linked.index
    renderPrinterOptions()
    showTemplateFor(true)
    schedulePreview()
  })
  let selectedZPLIndex = (printerLink.take(zplPrinters) ?? zplPrinters[0])?.index ?? -1
  const selected = (): PrinterInfo | undefined => zplPrinters.find(p => p.index === selectedZPLIndex)
  const keyOf = (p: PrinterInfo | undefined): string => p ? (p.nodeId ?? p.name) : ''
  const baseTemplate = (p: PrinterInfo | undefined): string => p?.zplTemplate ?? state.rawZPL
  let shownKey = ''

  // ── Printer selector (ZPL-only) ──
  const printerSel = el('select', { class: 'printer-select' })
  const renderPrinterOptions = (): void => {
    printerSel.innerHTML = ''
    if (!zplPrinters.length) {
      printerSel.append(el('option', { value: '-1' }, '(no ZPL printers online)'))
      selectedZPLIndex = -1
      return
    }
    zplPrinters.forEach(p => {
      const shape = p.label.length > 0
        ? `${p.label.width}×${p.label.length}mm`
        : `${p.label.width}mm endless`
      const serial = p.serial ? ` · ${p.serial}` : ''
      const details = p.details ? ` (${p.details})` : ''
      const opt = el('option', { value: String(p.index) }, `${p.name}${serial}${details} · ${p.label.isRound ? 'ø' : ''}${shape}`)
      if (p.index === selectedZPLIndex) opt.setAttribute('selected', '')
      printerSel.append(opt)
    })
  }
  renderPrinterOptions()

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

  // ── Template ──
  const templateArea = el('textarea', { class: 'zpl-textarea' }) as HTMLTextAreaElement
  templateArea.spellcheck = false
  const templateInfo = el('small', { class: 'zpl-info' })
  const resetTemplateBtn = btn('Reset template', 'btn btn-outline', () => {
    const p = selected()
    if (!confirm(p?.zplTemplate ? `Go back to ${p.name}'s template?` : 'Go back to the default template?')) return
    templateArea.value = baseTemplate(p)
    onTemplateChange()
  })

  function updateTemplateInfo(): void {
    const p = selected()
    const edited = keyOf(p) in saved.templates
    resetTemplateBtn.disabled = !edited
    templateInfo.textContent = edited
      ? 'Your edit, kept in this browser.'
      : p?.zplTemplate ? `${p.name}'s template.` : 'The default template.'
  }

  // Loads the selected printer's template, unless it's already showing.
  function showTemplateFor(force: boolean): void {
    const p = selected()
    const key = keyOf(p)
    if (!force && key === shownKey) {
      // Same printer: follow a changed admin template if the visitor hasn't edited.
      if (!(key in saved.templates) && templateArea.value !== baseTemplate(p)) {
        templateArea.value = baseTemplate(p)
        rebuildFields()
      }
      updateTemplateInfo()
      return
    }
    shownKey = key
    templateArea.value = saved.templates[key] ?? baseTemplate(p)
    rebuildFields()
    updateTemplateInfo()
  }

  // ── Variable fields (one label) ──
  const fieldsWrap = el('div', { class: 'zpl-fields' })
  const fieldsNote = el('small', { class: 'zpl-info' })
  const fieldsSection = section('Fields', fieldsNote, fieldsWrap)
  let fieldNames: string[] = []

  function rebuildFields(): void {
    const names = templateVariables(templateArea.value)
    if (names.map(norm).join('\n') !== fieldNames.map(norm).join('\n')) {
      fieldNames = names
      fieldsWrap.replaceChildren(...names.map(name => {
        const input = el('input', { type: 'text', class: 'text-input', placeholder: name }) as HTMLInputElement
        input.value = saved.values[norm(name)] ?? ''
        input.addEventListener('input', () => {
          saved.values[norm(name)] = input.value
          save()
          schedulePreview()
        })
        return el('label', {}, name, input)
      }))
    }
    updateMode()
  }

  function fieldValues(): Map<string, string> {
    return new Map(fieldNames.map(n => [norm(n), saved.values[norm(n)] ?? '']))
  }

  // ── CSV (serial print) ──
  const csvArea = el('textarea', { class: 'zpl-textarea', placeholder: 'Optional, for serial prints: one label per row.\nName,Serial\nAlice,0001\nBob,0002' }) as HTMLTextAreaElement
  csvArea.spellcheck = false
  csvArea.value = saved.csv
  const fileInput = el('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv,text/plain' }) as HTMLInputElement
  fileInput.style.display = 'none'
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0]
    if (!f) return
    csvArea.value = await f.text()
    fileInput.value = ''
    onCsvChange()
  })
  const loadBtn = btn('Load CSV file…', 'btn btn-outline', () => fileInput.click())
  const clearBtn = btn('Clear', 'btn btn-outline', () => { csvArea.value = ''; onCsvChange() })
  const csvInfo = el('small', { class: 'zpl-info' })

  function parsed(): { headers: string[]; rows: string[][] } {
    const all = parseCSV(csvArea.value)
    return { headers: (all[0] ?? []).map(h => h.trim()), rows: all.slice(1) }
  }

  // ── Mode: one label from the fields, or one per CSV row ──
  const previewTitle = el('small', { class: 'zpl-info' })
  function updateMode(): void {
    const { headers, rows } = parsed()
    const serial = rows.length > 0
    const inputs = [...fieldsWrap.querySelectorAll('input')] as HTMLInputElement[]
    inputs.forEach(i => { i.disabled = serial })
    fieldsSection.classList.toggle('hidden', fieldNames.length === 0)
    fieldsNote.textContent = serial ? 'Not used while the CSV has rows: each row fills these instead.' : ''

    if (!csvArea.value.trim()) {
      csvInfo.textContent = 'Leave empty to print one label from the fields above.'
    } else {
      const known = new Set(headers.map(norm))
      const missing = fieldNames.filter(v => !known.has(norm(v)))
      csvInfo.textContent = `${rows.length} label${rows.length === 1 ? '' : 's'}`
        + (headers.length ? ` · columns: ${headers.map(h => `$${h}$`).join(' ')}` : '')
        + (missing.length ? ` · not in the CSV: ${missing.map(v => `$${v}$`).join(' ')}` : '')
    }
    sendBtn.textContent = serial ? `Print ${rows.length} label${rows.length === 1 ? '' : 's'}` : 'Send to Printer'
    previewTitle.textContent = serial ? 'Preview of the first CSV row' : ''
  }

  // The ZPL for the preview: first CSV row, or the fields.
  function previewZPL(): string {
    const { headers, rows } = parsed()
    return fillTemplate(templateArea.value, rows.length ? rowValues(headers, rows[0]) : fieldValues())
  }

  // ── Preview ──
  const previewImg = el('img', { class: 'zpl-inline-preview hidden', alt: 'ZPL preview' })
  const placeholder = el('div', { class: 'zpl-preview-placeholder' }, 'Preview will appear here')
  const previewWrap = el('div', { class: 'zpl-preview-wrap' }, placeholder, previewImg)

  async function runPreview(): Promise<void> {
    if (selectedZPLIndex < 0) return
    try {
      const url = await api.previewZPL(selectedZPLIndex, previewZPL())
      previewImg.src = url
      previewImg.classList.remove('hidden')
      placeholder.classList.add('hidden')
      const printer = selected()
      if (printer) {
        previewWrap.style.borderRadius = printer.label.isRound ? '50%' : '0'
        previewWrap.style.overflow = 'hidden'
        previewImg.style.maxWidth = '100%'
        previewImg.style.maxHeight = '100%'
        previewImg.style.objectFit = 'contain'
      }
    } catch (e) {
      showStatus('Preview failed: ' + (e instanceof Error ? e.message : String(e)), false, 0)
    }
  }
  let previewTimer: number | null = null
  function schedulePreview(): void {
    if (previewTimer !== null) clearTimeout(previewTimer)
    previewTimer = window.setTimeout(() => { void runPreview() }, 600)
  }

  function onTemplateChange(): void {
    const key = keyOf(selected())
    if (key) {
      if (templateArea.value === baseTemplate(selected())) delete saved.templates[key]
      else saved.templates[key] = templateArea.value
      save()
    }
    rebuildFields()
    updateTemplateInfo()
    schedulePreview()
  }
  function onCsvChange(): void {
    saved.csv = csvArea.value
    save()
    updateMode()
    schedulePreview()
  }
  templateArea.addEventListener('input', onTemplateChange)
  csvArea.addEventListener('input', onCsvChange)

  // ── Printing ──
  let printing = false
  let stopRequested = false
  const previewBtn = btn('Preview', 'btn btn-outline btn-large', () => { void runPreview() })
  const stopBtn = btn('Stop', 'btn btn-outline btn-large hidden', () => { stopRequested = true })
  const sendBtn = btn('Send to Printer', 'btn btn-primary btn-large', async () => {
    if (printing) return
    if (selectedZPLIndex < 0) { showStatus('No ZPL printer available.', false); return }
    const { headers, rows } = parsed()
    let jobs: string[]
    if (rows.length) {
      if (rows.length > 1 && !confirm(`Print ${rows.length} labels?`)) return
      jobs = rows.map(r => fillTemplate(templateArea.value, rowValues(headers, r)))
    } else {
      const values = fieldValues()
      if (fieldNames.length && ![...values.values()].some(v => v.trim())) {
        showStatus('Fill in at least one field.', false)
        return
      }
      jobs = [fillTemplate(templateArea.value, values)]
    }

    printing = true
    stopRequested = false
    sendBtn.disabled = true
    if (jobs.length > 1) stopBtn.classList.remove('hidden')
    const printerIndex = selectedZPLIndex
    let done = 0
    try {
      for (const zpl of jobs) {
        if (stopRequested) break
        if (jobs.length > 1) showStatus(`Printing ${done + 1} / ${jobs.length}…`, true, 0)
        await api.sendRawZPL(printerIndex, zpl)
        await api.recordPrint('none', printerIndex)
        done++
      }
      if (stopRequested) showStatus(`Stopped after ${done} of ${jobs.length} labels.`, false, 0)
      else showStatus(jobs.length > 1 ? `${done} labels sent!` : 'ZPL sent!', true)
    } catch (e) {
      const where = jobs.length > 1 ? `Label ${done + 1} of ${jobs.length} failed (${done} sent): ` : 'Send ZPL failed: '
      showStatus(where + (e instanceof Error ? e.message : String(e)), false, 0)
    } finally {
      printing = false
      sendBtn.disabled = false
      stopBtn.classList.add('hidden')
    }
  })

  // ── Printer changes ──
  const unsubscribe = api.subscribePrinters((printers) => {
    const selectedKey = keyOf(selected())
    zplPrinters = printers.filter(p => isZplCompatible(p.type))
    const next = printerLink.take(zplPrinters) ?? zplPrinters.find(p => keyOf(p) === selectedKey)
    selectedZPLIndex = next ? next.index : (zplPrinters[0]?.index ?? -1)
    renderPrinterOptions()
    showTemplateFor(false)
    schedulePreview()
  })
  window.addEventListener('beforeunload', () => unsubscribe(), { once: true })
  printerSel.addEventListener('change', () => {
    selectedZPLIndex = parseInt((printerSel as HTMLSelectElement).value)
    showTemplateFor(true)
    schedulePreview()
  })

  showTemplateFor(true)
  schedulePreview()

  return el('div', { class: 'tab-content' },
    el('div', { class: 'zpl-toolbar' },
      printerSel,
      previewBtn,
      sendBtn,
      stopBtn,
    ),
    statusEl,
    el('hr', {}),
    // Same shape as the other tabs: preview | controls, with template and data side by side.
    el('div', { class: 'main-grid' },
      el('div', { class: 'preview-col' }, previewWrap, previewTitle),
      el('div', { class: 'controls-col controls-col-single' },
        fieldsSection,
        el('div', { class: 'zpl-editor-grid' },
          section('Template', templateArea, el('div', { class: 'zpl-row' }, resetTemplateBtn, templateInfo)),
          section('Data (CSV, one label per row)', csvArea, el('div', { class: 'zpl-row' }, loadBtn, clearBtn, fileInput, csvInfo)),
        ),
      ),
    ),
  )
}
