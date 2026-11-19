import type { PrinterInfo, FontInfo, AppInfo, PrintStats, ImageSourceKind, StaticModeConfig } from './types'
import {
  initServerTransport,
  getServerPrinterEntries,
  getServerBaseURL,
  isServerConnected,
  getServerLastError,
  onServerPrintersChanged,
  onServerStatsChanged,
  onServerConnectionChanged,
  getCachedServerStats,
  recordServerPrint,
  fetchServerFonts,
  uploadServerFont,
  sendServerJob,
  createServerPairingCode,
  type ServerPrinterEntry,
} from './server-client'
import { imageDataURLToQLRasterBase64, imageDataURLToSeikoRasterBase64, imageDataURLToZPL } from './zpl-image'
import readmeMarkdown from '../README.md?raw'

// Everything goes through stikka-server: printers, fonts and stats from its
// REST API and live WebSocket (see server-client.ts), print jobs as POSTs.

let appInfo: AppInfo | null = null
let sharedFonts: FontInfo[] = []

function zeroStats(): PrintStats {
  return {
    printed_total: 0,
    printed_cats: 0,
    printed_dogs: 0,
    printed_nametags: 0,
    printed_uploaded_images: 0,
    printed_webcam_images: 0,
    printed_without_image: 0,
  }
}

let cachedStats: PrintStats = zeroStats()
const statsListeners = new Set<() => void>()

let cachedPrinterEntries: ServerPrinterEntry[] = []
const printerListeners = new Set<() => void>()

// config.json is served by stikka-server itself (from its APP_* env vars and
// the Settings tab). No dummy-printer fallback: the server knows every
// enrolled printer, so an empty list really means none are enrolled.
export async function initTransport(config: StaticModeConfig): Promise<void> {
  appInfo = config.app
  await initServerTransport(config.server?.url ?? '')
  const syncPrinters = () => {
    // Offline printers can't print, so the label tabs don't offer them. They
    // are renumbered because callers address printers by position in this list
    // (the Settings and Map tabs read the full list from server-client).
    cachedPrinterEntries = getServerPrinterEntries()
      .filter(e => e.online)
      .map((e, index) => ({ ...e, printer: { ...e.printer, index } }))
    for (const listener of printerListeners) listener()
  }
  const syncStats = () => {
    cachedStats = getCachedServerStats() ?? cachedStats
    for (const listener of statsListeners) listener()
  }
  syncPrinters()
  syncStats()
  onServerPrintersChanged(syncPrinters)
  onServerStatsChanged(syncStats)
}

function currentPrinters(): PrinterInfo[] {
  return cachedPrinterEntries.map(e => e.printer)
}

function pickPrinter(printerIndex: number): PrinterInfo {
  const printers = currentPrinters()
  const selected = printers[printerIndex] ?? printers.find(p => p.index === printerIndex)
  if (!selected) throw new Error('No printer found at selected index')
  return selected
}

// Printers are addressed by node_id.
function serverNodeId(printer: PrinterInfo): string {
  if (!printer.nodeId) throw new Error(`Printer ${printer.name} has no node id`)
  return printer.nodeId
}

async function sendZPL(printer: PrinterInfo, zpl: string): Promise<void> {
  logZPLBeforeSend(printer.name, zpl)
  return sendServerJob(serverNodeId(printer), 'zpl', 'utf8', zpl)
}

async function sendQLRaster(printer: PrinterInfo, base64: string): Promise<void> {
  return sendServerJob(serverNodeId(printer), 'ql_raster', 'base64_bytes', base64)
}

async function sendSeikoRaster(printer: PrinterInfo, base64: string): Promise<void> {
  return sendServerJob(serverNodeId(printer), 'seiko_raster', 'base64_bytes', base64)
}

async function sendImage(printer: PrinterInfo, imageDataURL: string): Promise<void> {
  return sendServerJob(serverNodeId(printer), 'image', 'data_url', imageDataURL)
}

export async function fetchAppInfo(): Promise<AppInfo> {
  return appInfo ?? {
    name: 'Stikka',
    subtitle: '',
    zplExample: '^XA\n^CFA,30\n^FO50,20\n^FDStikka Test^FS\n^XZ',
    zplRawEnabled: true,
    cableLabelEnabled: false,
    textOverlayEnabled: true,
  }
}

export async function fetchPrinters(): Promise<PrinterInfo[]> {
  return currentPrinters()
}

export async function fetchFonts(): Promise<FontInfo[]> {
  const indexURL = `${import.meta.env.BASE_URL}fonts/index.json`
  let builtIn: FontInfo[] = []
  try {
    const res = await fetch(indexURL, { cache: 'no-store' })
    if (res.ok) {
      const data = await res.json() as { fonts?: Array<{ name: string; path: string }> }
      builtIn = (data.fonts ?? []).map(f => ({
        name: f.name,
        path: `${import.meta.env.BASE_URL}fonts/${f.path}`,
      }))
    }
  } catch {
    builtIn = []
  }

  // Fonts uploaded via the Fonts tab live on the server so they're available
  // to every browser, not just the one that uploaded them. They win over a
  // built-in font of the same name.
  try {
    sharedFonts = await fetchServerFonts()
  } catch (e) {
    console.warn('Could not fetch shared fonts:', e)
  }
  return [...builtIn.filter(f => !sharedFonts.some(s => s.name === f.name)), ...sharedFonts]
}

// Uploads a font to the server (added to whatever's already shared) so every
// browser picks it up, instead of it staying local to the uploader.
export async function publishFont(name: string, file: File): Promise<FontInfo> {
  const font = await uploadServerFont(name, file)
  sharedFonts = [...sharedFonts.filter(f => f.name !== font.name), font]
  return font
}

export async function printImage(printerIndex: number, imageDataURL: string): Promise<void> {
  const printer = pickPrinter(printerIndex)
  console.log(`[print] printImage: printer=${printer.name} type=${printer.type} dpi=${printer.dpi} label=${printer.label.width}x${printer.label.length}mm sourceDataURL=${imageDataURL.length} chars`)

  if (printer.type === 'brother_ql' || printer.type === 'ql') {
    const base64 = await imageDataURLToQLRasterBase64(imageDataURL, {
      printheadPx: printer.qlPrintheadPx,
      invalidateBytes: printer.qlInvalidateBytes,
      autoCut: printer.qlAutoCut,
      feedMarginDots: printer.qlFeedMarginDots,
      rightMarginDots: printer.qlRightMarginDots,
      labelWidthMm: printer.label.width,
      labelLengthMm: printer.label.length,
    })
    console.log(`[print] ql: sending raster, ${base64.length} base64 bytes`)
    await sendQLRaster(printer, base64)
    return
  }

  if (printer.type === 'seiko_slp' || printer.type === 'seiko') {
    const base64 = await imageDataURLToSeikoRasterBase64(imageDataURL, {
      maxDots: printer.seikoMaxDots,
      density: printer.seikoDensity,
      speed: printer.seikoSpeed,
      dpi: printer.dpi,
      labelWidthMm: printer.label.width,
      labelLengthMm: printer.label.length,
    })
    console.log(`[print] seiko: sending raster, ${base64.length} base64 bytes`)
    await sendSeikoRaster(printer, base64)
    return
  }

  if (printer.type === 'zpl' || printer.type === 'zebra') {
    const zpl = await imageDataURLToZPL(
      imageDataURL,
      printer.dpi,
      printer.label.width,
      printer.label.length,
      printer.label.verticalOffset,
      printer.zplCompressionSupported,
    )
    await sendZPL(printer, zpl)
    return
  }

  await sendImage(printer, imageDataURL)
}

export async function sendRawZPL(printerIndex: number, zpl: string): Promise<void> {
  await sendZPL(pickPrinter(printerIndex), zpl)
}

function logZPLBeforeSend(printerName: string, zpl: string): void {
  console.log(`[print] sending ZPL to ${printerName}, length=${zpl.length} chars`)
  console.log(zpl)
}

export async function previewZPL(printerIndex: number, zpl: string): Promise<string> {
  const printer = pickPrinter(printerIndex)
  const dpmm = Math.max(6, Math.round(printer.dpi / 25.4))
  const widthIn = Math.max(0.2, printer.label.width / 25.4)
  const lengthMm = printer.label.length > 0 ? printer.label.length : 76.2
  const heightIn = Math.max(0.2, lengthMm / 25.4)
  const encodedZPL = encodeURIComponent(zpl)
  return `https://api.labelary.com/v1/printers/${dpmm}dpmm/labels/${widthIn.toFixed(3)}x${heightIn.toFixed(3)}/0/${encodedZPL}`
}

// cdn2.thecatapi.com doesn't send Access-Control-Allow-Origin, so
// <img crossorigin="anonymous"> (needed for canvas readback/dithering) fails to load it
// silently. Route it through a CORS-adding image proxy; dog.ceo already sends the
// header itself and needs no proxying.
function corsProxyImageURL(url: string): string {
  return `https://images.weserv.nl/?url=${encodeURIComponent(url.replace(/^https?:\/\//, ''))}`
}

export async function fetchRandomImage(kind: 'cat' | 'dog'): Promise<string> {
  if (kind === 'cat') {
    const catRes = await fetch('https://api.thecatapi.com/v1/images/search')
    if (!catRes.ok) throw new Error(`Fetch cat metadata failed: ${catRes.status}`)
    const catData = await catRes.json() as Array<{ url?: string }>
    const catURL = catData?.[0]?.url
    if (!catURL) throw new Error('Cat API returned no image URL')
    return corsProxyImageURL(catURL)
  }

  if (kind === 'dog') {
    const dogRes = await fetch('https://dog.ceo/api/breeds/image/random')
    if (!dogRes.ok) throw new Error(`Fetch dog metadata failed: ${dogRes.status}`)
    const dogData = await dogRes.json() as { message?: string }
    if (!dogData.message) throw new Error('Dog API returned no image URL')
    return dogData.message
  }

  throw new Error(`No random image source for "${kind}"`)
}

export function getSourceRepoURL(): string {
  return 'https://github.com/stikka-factory/stikka-server'
}

// What the About tab shows the app is connected to.
export function getConnectionLabel(): string {
  return `server ${getServerBaseURL()}`
}

export function getServerURL(): string {
  return getServerBaseURL()
}

// POST /api/pairing-codes needs no auth -- pairing a printer is meant to be
// self-service from this flow, not an admin-only action.
export async function createPairingCode(name?: string): Promise<{ code: string; expires_at: string }> {
  return createServerPairingCode(name)
}

export async function fetchStats(): Promise<PrintStats> {
  return { ...cachedStats }
}

// The server counts the print against the printer the job went to and
// broadcasts the new totals. Best-effort: a failed call just leaves the
// print untallied rather than blocking the print flow.
export async function recordPrint(kind: ImageSourceKind, printerIndex?: number): Promise<void> {
  try {
    const nodeId = printerIndex === undefined ? undefined : pickPrinter(printerIndex).nodeId
    await recordServerPrint(kind, nodeId)
  } catch (e) {
    console.warn('Could not record print statistics:', e)
  }
}

export function subscribeSharedStats(onChange: (stats: PrintStats) => void): () => void {
  const listener = () => onChange({ ...cachedStats })
  statsListeners.add(listener)
  return () => statsListeners.delete(listener)
}

export async function fetchReadme(): Promise<string> {
  return readmeMarkdown
}

// The printer list comes from the server's live WebSocket.
export function subscribePrinters(onChange: (printers: PrinterInfo[]) => void): () => void {
  const listener = () => onChange(currentPrinters())
  printerListeners.add(listener)
  return () => printerListeners.delete(listener)
}

// Distinct from subscribePrinters(): this fires on the server WebSocket
// itself (connect/disconnect/error), for UI that only cares about connection
// status (e.g. the About tab's banner).
export function subscribeConnection(onChange: () => void): () => void {
  return onServerConnectionChanged(onChange)
}

export interface PrinterMeta {
  online: boolean
  busy: boolean
  lastError: string | null
  roll: 'ok' | 'low' | 'empty'
}

export function getPrinterMetaByIndex(printerIndex: number): PrinterMeta | null {
  const entry = cachedPrinterEntries[printerIndex]
  if (!entry) return null
  return { online: entry.online, busy: entry.busy, lastError: entry.lastError, roll: entry.roll }
}

export function getConnectionState(): { connected: boolean; lastError: string | null } {
  return { connected: isServerConnected(), lastError: getServerLastError() }
}
