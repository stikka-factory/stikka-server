import type { PrintStats } from './types'
import * as api from './api'
import { marked } from 'marked'
import { el } from './dom-helpers'
import { getCachedServerStatsDetail, getServerPrinterEntries, onServerPrintersChanged, onServerStatsChanged } from './server-client'

export function buildAboutTab(): HTMLElement {
  const connectionEl = el('div', { class: 'status-msg' })
  const statsEl = el('div', { class: 'about-stats' })
  const readmeTitleEl = el('h3', {}, 'README')
  const readmeEl = el('div', { class: 'about-readme' })
  const root = el('div', { class: 'tab-content' }, connectionEl, statsEl, readmeTitleEl, readmeEl)

  // ── Server connection ──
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

  // Print statistics are kept by the server, so this re-renders live whenever
  // any visitor prints. Rows are sources, columns are printers plus a total.
  const ROWS: Array<[string, keyof PrintStats]> = [
    ['Cats',            'printed_cats'],
    ['Dogs',            'printed_dogs'],
    ['Nametags',        'printed_nametags'],
    ['Webcam',          'printed_webcam_images'],
    ['Uploaded images', 'printed_uploaded_images'],
    ['No image',        'printed_without_image'],
    ['Total',           'printed_total'],
  ]

  function renderTable(columns: Array<{ title: string; stats: PrintStats }>): void {
    const tbody = el('tbody')
    for (const [label, field] of ROWS) {
      tbody.append(el('tr', { class: field === 'printed_total' ? 'stats-total-row' : '' },
        el('td', {}, label),
        ...columns.map(c => el('td', { class: 'stats-count' }, String(c.stats[field] ?? 0))),
      ))
    }
    statsEl.replaceChildren(
      el('h3', {}, 'Print Statistics'),
      // Wide tables (many printers) scroll inside this wrapper, not the page.
      el('div', { class: 'stats-scroll' },
        el('table', { class: 'stats-table' },
          el('thead', {}, el('tr', {}, el('th', {}, 'Source'), ...columns.map(c => el('th', { class: 'stats-count' }, c.title)))),
          tbody,
        ),
      ),
    )
  }

  const renderServerStats = (): void => {
    const detail = getCachedServerStatsDetail()
    if (!detail) return
    const names = new Map(getServerPrinterEntries().map(e => [e.printer.nodeId, e.printer.name]))
    const columns = Object.entries(detail.printers)
      .map(([id, stats]) => ({ title: names.get(id) ?? id, stats }))
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }))
    // Prints from before per-printer tracking, only while there are any.
    if (detail.unassigned.printed_total > 0) columns.push({ title: 'Earlier', stats: detail.unassigned })
    // Printers that haven't printed yet still get a (zero) column.
    for (const [id, name] of names) {
      if (id && !(id in detail.printers)) columns.push({ title: name, stats: { ...detail.unassigned, ...Object.fromEntries(ROWS.map(([, f]) => [f, 0])) } })
    }
    columns.push({ title: 'Total', stats: detail.total })
    renderTable(columns)
  }
  renderServerStats()
  const unsubStats = onServerStatsChanged(renderServerStats)
  const unsubPrinters = onServerPrintersChanged(renderServerStats)
  window.addEventListener('beforeunload', () => { unsubStats(); unsubPrinters() }, { once: true })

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
