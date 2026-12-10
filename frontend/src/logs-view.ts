// Admin > Logs: the server's recent log lines (printer events, warnings,
// errors), newest first. Polls while the sub-tab is shown. The server keeps
// the last 1000 lines in memory only; the full history is in its journal.

import { fetchServerLogs, hasAdminToken, type ServerLogEntry } from './server-client'
import { el, section, toggle } from './dom-helpers'

const POLL_MS = 5000
const KEEP = 1000

type Msg = { set: (m: string, ok: boolean) => void; el: HTMLElement }

function timeText(ms: number): string {
  const d = new Date(ms)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString()} ${time}`
}

export function buildLogsView(
  makeStatus: () => Msg,
  fail: (msg: Msg, e: unknown) => void,
): { el: HTMLElement; start: () => void; stop: () => void } {
  let entries: ServerLogEntry[] = []
  let last = 0
  let timer: number | undefined
  let paused = false
  // Shown: only then does it poll.
  let active = false
  let level: 'all' | 'warn' | 'error' = 'all'

  const msg = makeStatus()
  const list = el('div', { class: 'log-list' })
  const filterInput = el('input', { type: 'search', class: 'settings-input log-filter', placeholder: 'Filter by printer or text', autocomplete: 'off' }) as HTMLInputElement
  const levelSel = el('select', { class: 'settings-input' },
    el('option', { value: 'all' }, 'All'),
    el('option', { value: 'warn' }, 'Warnings and errors'),
    el('option', { value: 'error' }, 'Errors only'),
  ) as HTMLSelectElement

  const render = (): void => {
    const q = filterInput.value.trim().toLowerCase()
    const shown = entries.filter(e =>
      (level === 'all' || e.level === 'error' || (level === 'warn' && e.level === 'warn'))
      && (!q || e.msg.toLowerCase().includes(q) || (e.printer ?? '').toLowerCase().includes(q)),
    )
    list.replaceChildren(
      ...(shown.length === 0
        ? [el('p', { class: 'log-empty' }, entries.length === 0 ? 'No log lines since the server started.' : 'No lines match the filter.')]
        : shown.slice().reverse().map(e => el('div', { class: `log-line log-${e.level}` },
          el('span', { class: 'log-time' }, timeText(e.time)),
          el('span', { class: 'log-level' }, e.level),
          el('span', { class: 'log-msg' }, e.msg),
        ))),
    )
  }

  const poll = async (): Promise<void> => {
    if (!hasAdminToken()) return
    try {
      let res = await fetchServerLogs(last)
      // The server restarted and its buffer starts over: load it from scratch.
      if (res.last < last) {
        entries = []
        res = await fetchServerLogs(0)
      }
      last = res.last
      if (res.entries.length > 0) {
        entries = entries.concat(res.entries).slice(-KEEP)
        render()
      }
      msg.set('', true)
    } catch (e) {
      fail(msg, e)
    }
  }

  const schedule = (): void => {
    window.clearTimeout(timer)
    if (active && !paused) timer = window.setTimeout(() => { void poll().finally(schedule) }, POLL_MS)
  }

  filterInput.addEventListener('input', render)
  levelSel.addEventListener('change', () => {
    level = levelSel.value as typeof level
    render()
  })
  const pauseToggle = toggle('Pause', false, v => {
    paused = v
    if (!v && active) void poll().finally(schedule)
    else window.clearTimeout(timer)
  })

  render()
  return {
    el: el('div', {},
      section('Logs',
        el('p', {}, 'The last 1000 lines since the server started, newest first. Updates every 5 seconds.'),
        el('div', { class: 'settings-row' }, filterInput, levelSel, pauseToggle),
        msg.el,
        list,
      ),
    ),
    start() {
      active = true
      if (!paused) void poll().finally(schedule)
    },
    stop() {
      active = false
      window.clearTimeout(timer)
      timer = undefined
    },
  }
}
