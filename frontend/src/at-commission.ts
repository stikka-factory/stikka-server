// Commissions a node over USB through its serial AT interface (Web Serial,
// Chromium-based browsers). Same dialogue as stikka-esp32's
// scripts/commission.py: wait for config mode (BOOT held 10 s), send the
// settings, pair with a pairing code this page requests itself, then check
// the node reports "connected".
//
// The form and the AT dialogue are also used by Settings > Printers to edit a
// printer that is already paired: there the form starts from the printer's
// current values, only changed fields are sent, and pairing is skipped.

import * as api from './api'
import { btn, el, section } from './dom-helpers'

// Just the parts of Web Serial this uses (not in TypeScript's DOM lib).
interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>
  close(): Promise<void>
  readable: ReadableStream<Uint8Array> | null
  writable: WritableStream<Uint8Array> | null
}
interface SerialLike {
  requestPort(): Promise<SerialPortLike>
}

export const PRINTER_TYPES = ['zpl_network', 'zpl_usb_host', 'ql_usb_host', 'seiko_usb_host'] as const
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

export class AtError extends Error {}

class AtSession {
  private lines: string[] = []
  private partial = ''
  private waiters: Array<() => void> = []
  private reader: ReadableStreamDefaultReader<Uint8Array>
  private writer: WritableStreamDefaultWriter<Uint8Array>
  private closed = false

  constructor(private port: SerialPortLike) {
    this.reader = port.readable!.getReader()
    this.writer = port.writable!.getWriter()
    void this.pump()
  }

  private async pump(): Promise<void> {
    const decoder = new TextDecoder()
    try {
      while (!this.closed) {
        const { value, done } = await this.reader.read()
        if (done) break
        this.partial += decoder.decode(value, { stream: true })
        const parts = this.partial.split(/[\r\n]+/)
        this.partial = parts.pop() ?? ''
        for (const p of parts) if (p.trim()) this.lines.push(p.trim())
        this.waiters.splice(0).forEach(w => w())
      }
    } catch {
      // The port was unplugged or closed.
    }
    this.waiters.splice(0).forEach(w => w())
  }

  private async nextLine(timeoutMs: number): Promise<string | null> {
    const end = Date.now() + timeoutMs
    while (Date.now() < end) {
      const line = this.lines.shift()
      if (line !== undefined) return line
      await new Promise<void>(resolve => {
        const t = setTimeout(resolve, Math.min(200, end - Date.now()))
        this.waiters.push(() => { clearTimeout(t); resolve() })
      })
    }
    return null
  }

  drain(): void {
    this.lines = []
    this.partial = ''
  }

  async send(line: string): Promise<void> {
    await this.writer.write(new TextEncoder().encode(line + '\r'))
  }

  // One AT command; resolves with its output lines, rejects on ERROR/timeout.
  async command(line: string, timeoutMs = 8000): Promise<string[]> {
    this.drain()
    await this.send(line)
    const out: string[] = []
    const end = Date.now() + timeoutMs
    while (Date.now() < end) {
      const text = await this.nextLine(end - Date.now())
      if (text === null) break
      if (text === 'OK') return out
      if (text.startsWith('ERROR')) throw new AtError(`${line}: ${text}`)
      if (text === line || line.startsWith(text) || text.endsWith(line)) continue  // the node echoes input
      out.push(text)
    }
    throw new AtError(`${line}: no OK within ${Math.round(timeoutMs / 1000)}s`)
  }

  async close(): Promise<void> {
    this.closed = true
    try { await this.reader.cancel() } catch { /* already gone */ }
    try { this.reader.releaseLock() } catch { /* ignore */ }
    try { this.writer.releaseLock() } catch { /* ignore */ }
    try { await this.port.close() } catch { /* ignore */ }
  }
}

const quote = (v: string): string => {
  if (v.includes('"')) throw new AtError('Values may not contain double quotes.')
  return `"${v}"`
}

export function webSerial(): SerialLike | undefined {
  return (navigator as unknown as { serial?: SerialLike }).serial
}

export const WEB_SERIAL_NOTE = 'This needs Web Serial, which is available in Chromium-based browsers (Chrome, Edge) over HTTPS or localhost.'

// "47.3769, 8.5417" (comma, semicolon or space between). null = empty.
export function parseCoords(text: string): { lat: number; lon: number } | null | 'bad' {
  const t = text.trim()
  if (!t) return null
  const m = t.match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/)
  if (!m) return 'bad'
  const lat = Number(m[1]), lon = Number(m[2])
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : 'bad'
}

// ── The form ───────────────────────────────────────────────────────────────

export interface CommissionValues {
  ssid: string
  wifiPassword: string
  name: string
  details: string
  location: 'auto' | 'fixed' | 'off'
  coords: string
  type: string  // one of PRINTER_TYPES, or '' when unknown
  host: string
  port: string
  dpi: string
  width: string
  length: string
  adminPassword: string
}

const EMPTY: CommissionValues = {
  ssid: '', wifiPassword: '', name: '', details: '', location: 'auto', coords: '',
  type: PRINTER_TYPES[0], host: '', port: '', dpi: '', width: '', length: '', adminPassword: '',
}

export interface CommissionForm {
  el: HTMLElement
  initial: CommissionValues
  values(): CommissionValues
}

// `edit` labels the fields for a printer that already has settings: empty
// Wi-Fi and passwords mean "keep what the printer has".
export function buildCommissionForm(start: Partial<CommissionValues> = {}, edit = false): CommissionForm {
  const initial: CommissionValues = { ...EMPTY, ...start }
  const input = (label: string, value: string, attrs: Record<string, unknown> = {}): { row: HTMLElement; input: HTMLInputElement } => {
    const i = el('input', { type: 'text', class: 'text-input', autocomplete: 'off', ...attrs }) as HTMLInputElement
    i.value = value
    return { row: el('label', {}, label, i), input: i }
  }
  const ssid = input(edit ? 'Wi-Fi network (SSID; empty = unchanged)' : 'Wi-Fi network (SSID)', initial.ssid)
  const wifiPw = input('Wi-Fi password (empty for an open network)', initial.wifiPassword, { type: 'password', autocomplete: 'new-password' })
  const showWifiPw = (): void => { wifiPw.row.style.display = edit && !ssid.input.value.trim() ? 'none' : '' }
  ssid.input.addEventListener('input', showWifiPw)
  showWifiPw()
  const name = input(edit ? 'Name' : 'Printer name (optional)', initial.name, { placeholder: 'front-desk', maxlength: '64' })
  const details = input('Details (optional, free text)', initial.details, { placeholder: 'Front desk', maxlength: '100' })
  const locationSel = el('select', { class: 'settings-input' },
    el('option', { value: 'auto' }, 'Automatic (the server locates it from nearby Wi-Fi)'),
    el('option', { value: 'fixed' }, 'Fixed coordinates'),
    el('option', { value: 'off' }, 'None'),
  ) as HTMLSelectElement
  locationSel.value = initial.location
  const coords = input('Coordinates (lat, lon)', initial.coords, { placeholder: '47.3769, 8.5417' })
  const showCoords = (): void => { coords.row.style.display = locationSel.value === 'fixed' ? '' : 'none' }
  locationSel.addEventListener('change', showCoords)
  showCoords()
  const typeSel = el('select', { class: 'settings-input' },
    ...(initial.type ? [] : [el('option', { value: '' }, 'Unknown (unchanged)')]),
    ...PRINTER_TYPES.map(t => el('option', { value: t }, t)),
  ) as HTMLSelectElement
  typeSel.value = initial.type
  const host = input('Printer host (network printers)', initial.host, { placeholder: '10.0.0.5' })
  const port = input('Printer port', initial.port, { placeholder: '9100' })
  const showNet = (): void => { [host.row, port.row].forEach(r => { r.style.display = typeSel.value === 'zpl_network' ? '' : 'none' }) }
  typeSel.addEventListener('change', showNet)
  showNet()
  const dpi = input('Resolution (dpi, optional)', initial.dpi, { placeholder: '203' })
  const width = input('Label width (mm)', initial.width, { placeholder: '100' })
  const length = input('Label length (mm, 0 = endless)', initial.length, { placeholder: '150' })
  const adminPw = input(edit ? 'Printer web UI password (empty = unchanged)' : 'Printer web UI password (optional)', initial.adminPassword, { type: 'password', autocomplete: 'new-password' })

  return {
    initial,
    el: el('div', { class: 'commission-form' },
      ssid.row, wifiPw.row, name.row, details.row,
      el('label', {}, 'Location', locationSel), coords.row,
      el('label', {}, 'Printer type', typeSel), host.row, port.row,
      dpi.row, width.row, length.row, adminPw.row,
    ),
    values: () => ({
      ssid: ssid.input.value.trim(),
      wifiPassword: wifiPw.input.value,
      name: name.input.value.trim(),
      details: details.input.value.trim(),
      location: locationSel.value as CommissionValues['location'],
      coords: coords.input.value.trim(),
      type: typeSel.value,
      host: host.input.value.trim(),
      port: port.input.value.trim(),
      dpi: dpi.input.value.trim(),
      width: width.input.value.trim(),
      length: length.input.value.trim(),
      adminPassword: adminPw.input.value,
    }),
  }
}

// An error message, or null when the values can be sent.
export function checkCommissionValues(v: CommissionValues, edit = false): string | null {
  if (!edit && !v.ssid) return 'Enter the Wi-Fi network.'
  if (v.location === 'fixed') {
    const pos = parseCoords(v.coords)
    if (!pos || pos === 'bad') return 'Coordinates look like 47.3769, 8.5417.'
  }
  return null
}

export type AtSetting = [key: string, value: string, text: boolean]

const locationValue = (v: CommissionValues): string => {
  if (v.location === 'off') return ''
  if (v.location === 'auto') return 'auto'
  const pos = parseCoords(v.coords)
  return pos && pos !== 'bad' ? `${pos.lat},${pos.lon}` : ''
}

// The AT settings for `v`. With `base` (editing a paired printer) only what
// changed is sent, and the name is left out: the server owns it.
export function atSettings(v: CommissionValues, base?: CommissionValues): AtSetting[] {
  const out: AtSetting[] = []
  const changed = (k: keyof CommissionValues): boolean => !base || v[k] !== base[k]
  const opt = (key: string, value: string, text: boolean): void => { if (value) out.push([key, value, text]) }
  // Wi-Fi first, the pairing code last (it needs the network).
  if (!base || v.ssid) out.push(['wifi.ssid', v.ssid, true], ['wifi.password', v.wifiPassword, true])
  if (v.type && changed('type')) out.push(['type', v.type, false])
  if (!base) opt('name', v.name, true)
  if (changed('details')) out.push(['details', v.details, true])
  if (changed('location') || (v.location === 'fixed' && changed('coords'))) out.push(['location', locationValue(v), true])
  if (v.type === 'zpl_network') {
    const typeChanged = changed('type')
    if (typeChanged || changed('host')) opt('target.host', v.host, true)
    if (typeChanged || changed('port')) opt('target.port', v.port, false)
  }
  if (changed('dpi')) opt('dpi', v.dpi, false)
  if (changed('width')) opt('label.width', v.width, false)
  if (changed('length')) opt('label.length', v.length, false)
  if (v.adminPassword) out.push(['admin.password', v.adminPassword, true])
  return out
}

// ── The USB dialogue ───────────────────────────────────────────────────────

export interface AtRun {
  settings: AtSetting[]
  // Request a pairing code (with this name) and pair the printer.
  pair?: { name?: string }
  // Editing: the printer's current name, to warn when another one is plugged in.
  expectName?: string
  setStatus: (text: string, ok: boolean) => void
  log: (text: string) => void
}

// Asks for a port, waits for config mode and sends the settings. Resolves with
// a success message; rejects with a readable error.
export async function runAtCommission(run: AtRun): Promise<string> {
  const serial = webSerial()
  if (!serial) throw new AtError(WEB_SERIAL_NOTE)
  let session: AtSession | null = null
  try {
    const chosen = await serial.requestPort()
    await chosen.open({ baudRate: 115200 })
    session = new AtSession(chosen)

    run.setStatus('Hold the printer\'s BOOT button for 10 seconds until its LED shows config mode…', true)
    let ready = false
    for (let i = 0; i < 120 && !ready; i++) {
      session.drain()
      await session.send('AT')
      ready = await session.command('AT', 1500).then(() => true, () => false)
    }
    if (!ready) throw new AtError('The printer did not enter config mode within two minutes.')
    run.log('Config mode is active.')

    if (run.expectName) {
      const out = await session.command('AT+status').catch(() => [] as string[])
      const server = out.find(l => l.startsWith('Server:')) ?? ''
      if (/paired as/.test(server) && !server.includes(run.expectName)
        && !window.confirm(`The connected printer reports "${server}", not "${run.expectName}". Send the settings anyway?`)) {
        await session.command('AT+exit').catch(() => {})
        throw new AtError('Cancelled: a different printer is connected.')
      }
    }

    for (const [key, value, text] of run.settings) {
      run.log(`AT+${key} ${/password/.test(key) ? '<hidden>' : value}`)
      await session.command(`AT+${key} ${text ? quote(value) : value}`)
    }

    if (!run.pair) {
      await session.command('AT+exit').catch(() => {})
      return 'Done: the settings were sent and the printer left config mode.'
    }

    run.setStatus('Requesting a pairing code…', true)
    const { code } = await api.createPairingCode(run.pair.name || undefined)
    run.log(`AT+server.url ${api.getServerURL()}`)
    await session.command(`AT+server.url ${quote(api.getServerURL())}`)
    run.log('AT+server.code <hidden>')
    await session.command(`AT+server.code ${quote(code)}`)

    run.setStatus('Waiting for the printer to pair with the server…', true)
    let serverLine = ''
    for (let i = 0; i < 25; i++) {
      await sleep(2000)
      const out = await session.command('AT+status')
      serverLine = out.find(l => l.startsWith('Server:')) ?? ''
      if (/paired as/.test(serverLine) && !/disconnected/.test(serverLine)) break
      if (/enrolling:|not paired:/.test(serverLine)) break
    }
    run.log(serverLine || 'No server status.')
    await session.command('AT+exit').catch(() => {})
    if (/paired as/.test(serverLine) && !/disconnected/.test(serverLine)) return 'Done: the printer is paired and online.'
    throw new AtError(serverLine ? `The printer did not pair: ${serverLine}` : 'The printer did not pair in time.')
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e)
    // Closing the port picker is not an error worth shouting about.
    throw new AtError(/No port selected/i.test(text) ? 'No port selected.' : text)
  } finally {
    await session?.close()
  }
}

// A status line and log pane for one run.
export function atRunOutput(): {
  el: HTMLElement[]
  reset: () => void
  log: (text: string) => void
  setStatus: (text: string, ok: boolean) => void
} {
  const logEl = el('div', { class: 'commission-log hidden' })
  const statusEl = el('div', { class: 'status-msg hidden' })
  return {
    el: [statusEl, logEl],
    reset: () => { logEl.textContent = ''; logEl.classList.add('hidden'); statusEl.className = 'status-msg hidden' },
    log: text => {
      logEl.classList.remove('hidden')
      logEl.textContent += text + '\n'
      logEl.scrollTop = logEl.scrollHeight
    },
    setStatus: (text, ok) => {
      statusEl.textContent = text
      statusEl.className = 'status-msg ' + (ok ? 'status-ok' : 'status-err')
    },
  }
}

export function buildAtCommissionSection(): HTMLElement {
  if (!webSerial()) return section('Commission over USB (AT)', el('p', {}, WEB_SERIAL_NOTE))

  const form = buildCommissionForm()
  const output = atRunOutput()
  let busy = false
  const run = btn('Connect and commission…', 'btn btn-primary btn-large', async () => {
    if (busy) return
    const v = form.values()
    const problem = checkCommissionValues(v)
    if (problem) { output.setStatus(problem, false); return }
    busy = true
    run.disabled = true
    output.reset()
    try {
      const done = await runAtCommission({ settings: atSettings(v), pair: { name: v.name }, log: output.log, setStatus: output.setStatus })
      output.setStatus(done, true)
    } catch (e) {
      output.setStatus(e instanceof Error ? e.message : String(e), false)
    } finally {
      busy = false
      run.disabled = false
    }
  })

  return section('Commission over USB (AT)',
    el('p', {}, 'Connect the printer\'s programming/UART USB port to this computer. Everything below is sent over its serial AT interface (hold BOOT for 10 seconds when asked), and a pairing code is requested and entered for you.'),
    form.el,
    el('div', { class: 'btn-row' }, run),
    ...output.el,
  )
}
