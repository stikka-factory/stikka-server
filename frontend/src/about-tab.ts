import type { PrintStats } from './types'
import * as api from './mqtt-api'
import { marked } from 'marked'
import { el } from './dom-helpers'

export function buildAboutTab(): HTMLElement {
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
