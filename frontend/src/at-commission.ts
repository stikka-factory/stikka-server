// Commissions a node over USB through its serial AT interface (Web Serial,
// Chromium-based browsers). Same dialogue as stikka-esp32's
// scripts/commission.py: wait for config mode (BOOT held 10 s), send the
// settings, pair with a pairing code this page requests itself, then check
// the node reports "connected".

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

const PRINTER_TYPES = ['zpl_network', 'zpl_usb_host', 'ql_usb_host', 'seiko_usb_host'] as const
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

class AtError extends Error {}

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

export function buildAtCommissionSection(): HTMLElement {
  const serial = (navigator as unknown as { serial?: SerialLike }).serial
  if (!serial) {
    return section('Commission over USB (AT)',
      el('p', {}, 'This needs Web Serial, which is available in Chromium-based browsers (Chrome, Edge) over HTTPS or localhost.'),
    )
  }

  const input = (label: string, attrs: Record<string, unknown> = {}): { row: HTMLElement; input: HTMLInputElement } => {
    const i = el('input', { type: 'text', class: 'text-input', autocomplete: 'off', ...attrs }) as HTMLInputElement
    return { row: el('label', {}, label, i), input: i }
  }
  const ssid = input('Wi-Fi network (SSID)')
  const wifiPw = input('Wi-Fi password (empty for an open network)', { type: 'password', autocomplete: 'new-password' })
  const name = input('Printer name (optional)', { placeholder: 'front-desk' })
  const details = input('Details (optional, free text)', { placeholder: 'Front desk', maxlength: '100' })
  const locationSel = el('select', { class: 'settings-input' },
    el('option', { value: 'auto' }, 'Automatic (the server locates it from nearby Wi-Fi)'),
    el('option', { value: 'fixed' }, 'Fixed coordinates'),
    el('option', { value: 'off' }, 'None'),
  ) as HTMLSelectElement
  const coords = input('Coordinates (lat, lon)', { placeholder: '47.3769, 8.5417' })
  coords.row.style.display = 'none'
  locationSel.addEventListener('change', () => { coords.row.style.display = locationSel.value === 'fixed' ? '' : 'none' })
  const typeSel = el('select', { class: 'settings-input' }, ...PRINTER_TYPES.map(t => el('option', { value: t }, t))) as HTMLSelectElement
  const host = input('Printer host (network printers)', { placeholder: '10.0.0.5' })
  const port = input('Printer port', { placeholder: '9100' })
  const netRows = [host.row, port.row]
  const showNet = (): void => netRows.forEach(r => { r.style.display = typeSel.value === 'zpl_network' ? '' : 'none' })
  typeSel.addEventListener('change', showNet)
  showNet()
  const dpi = input('Resolution (dpi, optional)', { placeholder: '203' })
  const width = input('Label width (mm)', { placeholder: '100' })
  const length = input('Label length (mm, 0 = endless)', { placeholder: '150' })
  const adminPw = input('Printer web UI password (optional)', { type: 'password', autocomplete: 'new-password' })

  const logEl = el('div', { class: 'commission-log hidden' })
  const statusEl = el('div', { class: 'status-msg hidden' })
  const log = (text: string): void => {
    logEl.classList.remove('hidden')
    logEl.textContent += text + '\n'
    logEl.scrollTop = logEl.scrollHeight
  }
  const setStatus = (text: string, ok: boolean): void => {
    statusEl.textContent = text
    statusEl.className = 'status-msg ' + (ok ? 'status-ok' : 'status-err')
  }

  let busy = false
  const run = btn('Connect and commission…', 'btn btn-primary btn-large', async () => {
    if (busy) return
    if (!ssid.input.value.trim()) { setStatus('Enter the Wi-Fi network.', false); return }
    let lat = 0, lon = 0
    if (locationSel.value === 'fixed') {
      const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(coords.input.value)
      lat = m ? Number(m[1]) : NaN
      lon = m ? Number(m[2]) : NaN
      if (!m || Math.abs(lat) > 90 || Math.abs(lon) > 180) { setStatus('Coordinates look like 47.3769, 8.5417.', false); return }
    }
    busy = true
    run.disabled = true
    logEl.textContent = ''
    statusEl.className = 'status-msg hidden'
    let session: AtSession | null = null
    try {
      const chosen = await serial.requestPort()
      await chosen.open({ baudRate: 115200 })
      session = new AtSession(chosen)

      setStatus('Hold the printer\'s BOOT button for 10 seconds until its LED shows config mode…', true)
      let ready = false
      for (let i = 0; i < 120 && !ready; i++) {
        session.drain()
        await session.send('AT')
        ready = await session.command('AT', 1500).then(() => true, () => false)
      }
      if (!ready) throw new AtError('The printer did not enter config mode within two minutes.')
      log('Config mode is active.')

      // Wi-Fi first, the pairing code last (it needs the network).
      const settings: Array<[string, string, boolean]> = [
        ['wifi.ssid', ssid.input.value.trim(), true],
        ['wifi.password', wifiPw.input.value, true],
        ['type', typeSel.value, false],
      ]
      const opt = (key: string, value: string, text: boolean): void => { if (value.trim()) settings.push([key, value.trim(), text]) }
      opt('name', name.input.value, true)
      settings.push(['details', details.input.value.trim(), true])
      settings.push(['location', locationSel.value === 'fixed' ? `${lat},${lon}` : locationSel.value === 'off' ? '' : 'auto', true])
      if (typeSel.value === 'zpl_network') {
        opt('target.host', host.input.value, true)
        opt('target.port', port.input.value, false)
      }
      opt('dpi', dpi.input.value, false)
      opt('label.width', width.input.value, false)
      opt('label.length', length.input.value, false)
      if (adminPw.input.value) settings.push(['admin.password', adminPw.input.value, true])

      for (const [key, value, text] of settings) {
        log(`AT+${key} ${/password/.test(key) ? '<hidden>' : value}`)
        await session.command(`AT+${key} ${text ? quote(value) : value}`)
      }

      setStatus('Requesting a pairing code…', true)
      const { code } = await api.createPairingCode(name.input.value.trim() || undefined)
      log(`AT+server.url ${api.getServerURL()}`)
      await session.command(`AT+server.url ${quote(api.getServerURL())}`)
      log('AT+server.code <hidden>')
      await session.command(`AT+server.code ${quote(code)}`)

      setStatus('Waiting for the printer to pair with the server…', true)
      let serverLine = ''
      for (let i = 0; i < 25; i++) {
        await sleep(2000)
        const out = await session.command('AT+status')
        serverLine = out.find(l => l.startsWith('Server:')) ?? ''
        if (/paired as/.test(serverLine) && !/disconnected/.test(serverLine)) break
        if (/enrolling:|not paired:/.test(serverLine)) break
      }
      log(serverLine || 'No server status.')
      await session.command('AT+exit').catch(() => {})
      if (/paired as/.test(serverLine) && !/disconnected/.test(serverLine)) setStatus('Done: the printer is paired and online.', true)
      else throw new AtError(serverLine ? `The printer did not pair: ${serverLine}` : 'The printer did not pair in time.')
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e)
      // Closing the port picker is not an error worth shouting about.
      setStatus(/No port selected/i.test(text) ? 'No port selected.' : text, false)
    } finally {
      await session?.close()
      busy = false
      run.disabled = false
    }
  })

  return section('Commission over USB (AT)',
    el('p', {}, 'Connect the printer\'s programming/UART USB port to this computer. Everything below is sent over its serial AT interface (hold BOOT for 10 seconds when asked), and a pairing code is requested and entered for you.'),
    el('div', { class: 'commission-form' },
      ssid.row, wifiPw.row, name.row, details.row,
      el('label', {}, 'Location', locationSel), coords.row,
      el('label', {}, 'Printer type', typeSel), host.row, port.row,
      dpi.row, width.row, length.row, adminPw.row,
    ),
    el('div', { class: 'btn-row' }, run),
    statusEl,
    logEl,
  )
}
