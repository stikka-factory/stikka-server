// Transport: the web app talks to stikka-server over HTTPS and one WebSocket
// (/api/ws) for live updates. Printer status, fonts and stats all come from
// the server.
// See github.com/stikka-factory/stikka-server for the API.

import type { FontInfo, PrintStats, PrinterInfo, ServerStats } from './types'

// One printer as GET /api/printers and the printer.updated event return it
// (PrinterView in stikka-server's hub.ts).
interface ServerPrinter {
  node_id: string
  name: string
  online: boolean
  state: string
  error: { code: string; message?: string } | null
  printer: {
    protocol?: string
    method?: string
    dpi?: number
    label?: Partial<PrinterInfo['label']>
    capabilities?: Record<string, unknown>
  } | null
  roll: { state: 'ok' | 'low' | 'empty'; source: string } | null
  // source: 'manual' (pinned here), 'node' (set on the printer) or 'wifi'.
  location: { lat: number; lon: number; source?: string | null } | null
  details?: string | null
  firmware?: string | null
  firmware_env?: string | null
  update?: FirmwareUpdateState | null
  zpl_template?: string | null
}

// Last remote firmware update of a printer.
export interface FirmwareUpdateState {
  target: string | null
  status: 'requested' | 'downloading' | 'flashing' | 'rebooting' | 'failed' | 'done'
  message: string | null
  at: string | null
}

export interface FirmwareImage {
  env: string
  version: string
  size: number
  sha256: string
  url: string
  is_default: boolean
}

export interface ServerPrinterEntry {
  printer: PrinterInfo
  online: boolean
  busy: boolean
  lastError: string | null
  roll: 'ok' | 'low' | 'empty'
  firmware: string | null
  firmwareEnv: string | null
  update: FirmwareUpdateState | null
  coords: { lat: number; lon: number } | null
  coordsSource: string | null
  // Connection as the printer reports it, e.g. "zpl_network"; null if unknown.
  connection: string | null
  // Resolution the printer reported (printer.dpi falls back to 203).
  reportedDpi: number | null
}

type ServerEvent =
  | { type: 'snapshot'; printers: ServerPrinter[]; stats: ServerStats }
  | { type: 'printer.updated'; printer: ServerPrinter }
  | { type: 'printer.removed'; node_id: string }
  | { type: 'stats.updated'; stats: ServerStats }
  | { type: 'fonts.updated' }
  | { type: 'job.updated' }

let baseURL = ''
let socket: WebSocket | null = null
let connected = false
let lastError: string | null = null
let reconnectAttempt = 0
const printers = new Map<string, ServerPrinter>()
let stats: ServerStats | null = null

const printerListeners = new Set<() => void>()
const statsListeners = new Set<() => void>()
const connectionListeners = new Set<() => void>()

function notify(listeners: Set<() => void>): void {
  for (const listener of listeners) listener()
}

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

// Defaults for whatever the node hasn't reported yet.
function toPrinterInfo(p: ServerPrinter, index: number): PrinterInfo {
  const label = p.printer?.label ?? {}
  const caps = p.printer?.capabilities ?? {}
  return {
    index,
    nodeId: p.node_id,
    name: p.name,
    serial: '',
    details: p.details ?? '',
    zplTemplate: p.zpl_template ?? undefined,
    type: p.printer?.protocol ?? 'zpl',
    dpi: num(p.printer?.dpi, 203),
    label: {
      width: num(label.width, 80),
      length: num(label.length, 80),
      isRound: bool(label.isRound, false),
      verticalOffset: num(label.verticalOffset, 0),
      cut: bool(label.cut, false),
    },
    zplCompressionSupported: bool(caps.zplCompression, false),
    qlPrintheadPx: num(caps.qlPrintheadPx, 720),
    qlInvalidateBytes: num(caps.qlInvalidateBytes, 200),
    qlAutoCut: bool(caps.qlAutoCut, true),
    qlFeedMarginDots: num(caps.qlFeedMarginDots, 35),
    qlRightMarginDots: num(caps.qlRightMarginDots, 0),
    seikoMaxDots: num(caps.seikoMaxDots, 576),
    seikoDensity: num(caps.seikoDensity, 0),
    seikoSpeed: num(caps.seikoSpeed, 2),
  }
}

export function getServerPrinterEntries(): ServerPrinterEntry[] {
  return [...printers.values()]
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    .map((p, index) => ({
      printer: toPrinterInfo(p, index),
      online: p.online,
      busy: p.state === 'printing',
      lastError: p.error ? (p.error.message ?? p.error.code) : null,
      roll: p.roll?.state ?? 'ok',
      firmware: p.firmware ?? null,
      firmwareEnv: p.firmware_env ?? null,
      update: p.update ?? null,
      coords: p.location ? { lat: p.location.lat, lon: p.location.lon } : null,
      coordsSource: p.location?.source ?? null,
      connection: p.printer?.protocol && p.printer.method ? `${p.printer.protocol}_${p.printer.method}` : null,
      reportedDpi: typeof p.printer?.dpi === 'number' ? p.printer.dpi : null,
    }))
}

function url(path: string): string {
  return `${baseURL}${path}`
}

function wsURL(): string {
  const u = new URL(url('/api/ws'), window.location.href)
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
  return u.toString()
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url(path), init)
  const text = await res.text()
  const body = text ? JSON.parse(text) : null
  if (!res.ok) throw new Error(body?.message ?? body?.error ?? `HTTP ${res.status}`)
  return body as T
}

function onEvent(event: ServerEvent): void {
  switch (event.type) {
    case 'snapshot':
      printers.clear()
      for (const p of event.printers) printers.set(p.node_id, p)
      stats = event.stats
      notify(printerListeners)
      notify(statsListeners)
      break
    case 'printer.updated':
      printers.set(event.printer.node_id, event.printer)
      notify(printerListeners)
      break
    case 'printer.removed':
      printers.delete(event.node_id)
      notify(printerListeners)
      break
    case 'stats.updated':
      stats = event.stats
      notify(statsListeners)
      break
  }
}

function setConnected(value: boolean, error: string | null): void {
  connected = value
  lastError = error
  notify(connectionListeners)
}

function openSocket(onFirstSnapshot?: () => void): void {
  const ws = new WebSocket(wsURL())
  socket = ws
  ws.addEventListener('open', () => {
    reconnectAttempt = 0
    setConnected(true, null)
  })
  ws.addEventListener('message', e => {
    try {
      const event = JSON.parse(String(e.data)) as ServerEvent
      onEvent(event)
      if (event.type === 'snapshot' && onFirstSnapshot) {
        onFirstSnapshot()
        onFirstSnapshot = undefined
      }
    } catch (err) {
      console.warn('Ignoring malformed server event:', err)
    }
  })
  ws.addEventListener('close', () => {
    if (socket !== ws) return
    const delayS = Math.min(30, 2 ** reconnectAttempt++)
    setConnected(false, `reconnecting in ${delayS}s`)
    window.setTimeout(() => openSocket(onFirstSnapshot), delayS * 1000)
  })
}

// Resolves once the first snapshot (printers + stats) has arrived, or after
// a few seconds so a slow or unreachable server doesn't block the UI.
export async function initServerTransport(serverURL: string): Promise<void> {
  baseURL = serverURL.replace(/\/+$/, '')
  if (socket) {
    const old = socket
    socket = null
    old.close()
  }
  await new Promise<void>(resolve => {
    const timer = window.setTimeout(resolve, 5000)
    openSocket(() => {
      window.clearTimeout(timer)
      resolve()
    })
  })
}

export function getServerBaseURL(): string {
  return baseURL || window.location.origin
}

export function isServerConnected(): boolean {
  return connected
}

export function getServerLastError(): string | null {
  return lastError
}

export function onServerPrintersChanged(listener: () => void): () => void {
  printerListeners.add(listener)
  return () => printerListeners.delete(listener)
}

export function onServerStatsChanged(listener: () => void): () => void {
  statsListeners.add(listener)
  return () => statsListeners.delete(listener)
}

export function onServerConnectionChanged(listener: () => void): () => void {
  connectionListeners.add(listener)
  return () => connectionListeners.delete(listener)
}

export async function fetchServerStats(): Promise<PrintStats> {
  stats = await request<ServerStats>('/api/stats')
  return stats.total
}

// Overall counters (all printers plus the pre-per-printer bucket).
export function getCachedServerStats(): PrintStats | null {
  return stats?.total ?? null
}

// Per-printer counters keyed by node_id, for the About tab.
export function getCachedServerStatsDetail(): ServerStats | null {
  return stats
}

export async function recordServerPrint(kind: string, nodeId?: string): Promise<void> {
  await request('/api/stats/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(nodeId ? { kind, node_id: nodeId } : { kind }),
  })
}

// ── Admin tab ─────────────────────────────────────────────────
// The admin password is the server's ADMIN_TOKEN. It lives in sessionStorage
// only, so closing the tab logs out, and is sent as a bearer token.

const ADMIN_KEY = 'stikka_admin_token'

function readAdminToken(): string | null {
  try {
    return window.sessionStorage.getItem(ADMIN_KEY)
  } catch {
    return null
  }
}

let adminToken: string | null = readAdminToken()

export function hasAdminToken(): boolean {
  return adminToken !== null
}

export function adminLogout(): void {
  adminToken = null
  try {
    window.sessionStorage.removeItem(ADMIN_KEY)
  } catch {
    // sessionStorage unavailable: the in-memory token is already cleared.
  }
}

export async function adminLogin(password: string): Promise<void> {
  try {
    await request('/api/admin/check', { headers: { authorization: `Bearer ${password}` } })
  } catch (e) {
    throw new Error(e instanceof Error && e.message === 'unauthorized' ? 'Wrong admin password.' : String(e instanceof Error ? e.message : e))
  }
  adminToken = password
  try {
    window.sessionStorage.setItem(ADMIN_KEY, password)
  } catch {
    // Kept in memory only.
  }
}

async function adminRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!adminToken) throw new Error('Not logged in.')
  try {
    return await request<T>(path, {
      ...init,
      headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), authorization: `Bearer ${adminToken}` },
    })
  } catch (e) {
    if (e instanceof Error && e.message === 'unauthorized') {
      adminLogout()
      throw new Error('Admin password rejected. Log in again.')
    }
    throw e
  }
}

export interface ServerSettings {
  hidden_tabs: string[]
  hidden_themes: string[]
  default_theme: string | null
  theme_colors?: Record<string, Record<string, string>>
  title?: string
  subtitle?: string
  // null = back to the default
  zpl_example?: string | null
}

export async function saveServerSettings(settings: ServerSettings): Promise<void> {
  await adminRequest('/api/settings', { method: 'PUT', body: JSON.stringify(settings) })
}

// Sets a new admin password and keeps this session logged in with it.
export async function changeAdminPassword(newPassword: string): Promise<void> {
  await adminRequest('/api/admin/password', { method: 'PUT', body: JSON.stringify({ new_password: newPassword }) })
  adminToken = newPassword
  try {
    window.sessionStorage.setItem(ADMIN_KEY, newPassword)
  } catch {
    // Kept in memory only.
  }
}

export async function deleteServerPrinter(nodeId: string): Promise<void> {
  await adminRequest(`/api/printers/${encodeURIComponent(nodeId)}`, { method: 'DELETE' })
}

export async function renameServerPrinter(nodeId: string, name: string): Promise<void> {
  await adminRequest(`/api/printers/${encodeURIComponent(nodeId)}`, { method: 'PATCH', body: JSON.stringify({ name }) })
}

// lat/lon pins the printer by hand; null drops the pin so Wi-Fi location applies again.
export async function setServerPrinterLocation(nodeId: string, pos: { lat: number; lon: number } | null): Promise<void> {
  const path = `/api/printers/${encodeURIComponent(nodeId)}/location`
  if (pos) await adminRequest(path, { method: 'PUT', body: JSON.stringify(pos) })
  else await adminRequest(path, { method: 'DELETE' })
}

// Sizes in mm, length 0 = endless. The printer must be online.
// null or blank = back to the site's default template.
export async function setServerPrinterZplTemplate(nodeId: string, template: string | null): Promise<void> {
  await adminRequest(`/api/printers/${encodeURIComponent(nodeId)}/zpl-template`, { method: 'PUT', body: JSON.stringify({ template }) })
}

export async function setServerPrinterLabel(nodeId: string, width: number, length: number): Promise<void> {
  await adminRequest(`/api/printers/${encodeURIComponent(nodeId)}/label`, { method: 'PUT', body: JSON.stringify({ width, length }) })
}

export interface ServerLogEntry {
  seq: number
  time: number
  level: 'info' | 'warn' | 'error'
  msg: string
  printer?: string
}

// Log lines newer than `after` (the `last` of the previous call).
export async function fetchServerLogs(after = 0): Promise<{ entries: ServerLogEntry[]; last: number }> {
  return adminRequest(`/api/admin/logs${after > 0 ? `?after=${after}` : ''}`)
}

export async function fetchFirmwareCatalog(): Promise<FirmwareImage[]> {
  return (await adminRequest<{ firmware: FirmwareImage[] }>('/api/admin/firmware')).firmware
}

// Asks the printer to download and flash the image for its build (or `env`,
// for printers that don't report one). Progress arrives as printer updates.
export async function requestFirmwareUpdate(nodeId: string, env?: string): Promise<void> {
  await adminRequest(`/api/printers/${encodeURIComponent(nodeId)}/firmware`, {
    method: 'POST',
    body: JSON.stringify(env ? { env } : {}),
  })
}

export async function resetServerStats(): Promise<void> {
  await adminRequest('/api/stats', { method: 'DELETE' })
}

export async function fetchServerFonts(): Promise<FontInfo[]> {
  const { fonts } = await request<{ fonts: Array<{ name: string; url: string }> }>('/api/fonts')
  return fonts.map(f => ({ name: f.name, path: url(f.url) }))
}

export async function uploadServerFont(name: string, file: File): Promise<FontInfo> {
  const form = new FormData()
  form.append('name', name)
  form.append('file', file, file.name)
  const font = await request<{ name: string; url: string }>('/api/fonts', { method: 'POST', body: form })
  return { name: font.name, path: url(font.url) }
}

// The server queues the job for up to 5 minutes if the printer is offline
// and expires it after that, so this resolves once the job is accepted, not
// once it has printed.
// Self-service: anyone can request a pairing code (POST /api/pairing-codes
// needs no auth, see stikka-server's routes/api.ts) to type into a new
// node's own setup page alongside this server's address.
export async function createServerPairingCode(name?: string): Promise<{ code: string; expires_at: string }> {
  return request('/api/pairing-codes', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(name ? { name } : {}),
  })
}

export async function sendServerJob(
  nodeId: string,
  payloadType: 'zpl' | 'image' | 'ql_raster' | 'seiko_raster',
  payloadEncoding: 'utf8' | 'data_url' | 'base64_bytes',
  payload: string,
): Promise<void> {
  await request('/api/jobs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ node_id: nodeId, payload_type: payloadType, payload_encoding: payloadEncoding, payload }),
  })
}
