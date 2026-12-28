// Live state: which nodes are connected, which browsers are listening, and
// the operations that change node/job state and fan the change out to both.

import { createHash } from 'node:crypto'
import type { WebSocket } from 'ws'
import type { Config } from './config.js'
import type { Db } from './db.js'
import type { Geolocator, GeoSubmitter } from './geolocate.js'
import { newJobId } from './auth.js'
import {
  envelopeFor,
  NodeMessage,
  type JobStatus,
  type PayloadType,
  type ServerMessage,
} from './protocol.js'

export const NAME_PATTERN = /^[\p{L}\p{N} _.-]{1,64}$/u

export class NameTakenError extends Error {
  constructor(name: string) {
    super(`A printer named "${name}" already exists`)
  }
}

interface NodeRow {
  id: string
  name: string
  firmware: string | null
  firmware_env: string | null
  details: string | null
  update_target: string | null
  update_status: string | null
  update_message: string | null
  update_at: Date | null
  zpl_template: string | null
  state: string
  error: unknown
  printer: unknown
  roll: unknown
  health: unknown
  lat: number | null
  lon: number | null
  accuracy_m: number | null
  location_source: string | null
  location_at: Date | null
  online: boolean
  last_seen: Date | null
  created_at: Date
}

export interface PrinterView {
  node_id: string
  name: string
  online: boolean
  state: string
  error: unknown
  firmware: string | null
  firmware_env: string | null
  details: string | null
  // Last remote firmware update: target version and how far it got.
  update: { target: string | null; status: string; message: string | null; at: string | null } | null
  // ZPL tab template for this printer; null = the site's default.
  zpl_template: string | null
  printer: unknown
  roll: unknown
  node: unknown
  location: { lat: number; lon: number; accuracy_m: number | null; source: string | null; updated_at: string | null } | null
  last_seen: string | null
}

function toView(r: NodeRow): PrinterView {
  return {
    node_id: r.id,
    name: r.name,
    online: r.online,
    state: r.online ? r.state : 'offline',
    error: r.error,
    firmware: r.firmware,
    firmware_env: r.firmware_env,
    details: r.details,
    update: r.update_status
      ? { target: r.update_target, status: r.update_status, message: r.update_message, at: r.update_at?.toISOString() ?? null }
      : null,
    zpl_template: r.zpl_template,
    printer: r.printer,
    roll: r.roll,
    node: r.health,
    location:
      r.lat !== null && r.lon !== null
        ? {
            lat: r.lat,
            lon: r.lon,
            accuracy_m: r.accuracy_m,
            source: r.location_source,
            updated_at: r.location_at?.toISOString() ?? null,
          }
        : null,
    last_seen: r.last_seen?.toISOString() ?? null,
  }
}

const STATS_COLUMNS: Record<string, string> = {
  cat: 'printed_cats',
  dog: 'printed_dogs',
  nametag: 'printed_nametags',
  upload: 'printed_uploaded_images',
  webcam: 'printed_webcam_images',
  none: 'printed_without_image',
}

export type StatsKind = keyof typeof STATS_COLUMNS

const STAT_FIELDS = ['printed_total', ...Object.values(STATS_COLUMNS)] as const
type Counts = Record<(typeof STAT_FIELDS)[number], number>
export interface StatsView {
  total: Counts
  unassigned: Counts
  printers: Record<string, Counts>
}

function zeroCounts(): Counts {
  return Object.fromEntries(STAT_FIELDS.map(f => [f, 0])) as Counts
}

interface LiveNode {
  socket: WebSocket
  // Ping rounds since the node was last heard from (a pong or any message).
  missed: number
  // The first status after connecting tells whether the node just booted.
  uptimeSeen: boolean
}

// A node whose first status after connecting reports less uptime than this
// was restarted, not just reconnected.
const RESTART_UPTIME_S = 300

// A node is dropped after this many ping rounds without a sign of life, so
// with the default 20 s interval after 60-80 s: crowded Wi-Fi often stalls
// for half a minute and then carries on over the same TCP connection.
const PING_MAX_MISSED = 3

// A job that fails with one of these never reached the printer, so it is
// safe to send again. A node reports them from its payload download.
const DOWNLOAD_FAILURE = /^(download failed|download incomplete|checksum mismatch|could not open payload connection)/
// Attempts per print, the first one included.
const JOB_MAX_ATTEMPTS = 3

function labelText(label: unknown): string {
  const l = label as { width?: unknown; length?: unknown } | null | undefined
  if (!l || typeof l.width !== 'number') return 'unknown'
  return typeof l.length === 'number' && l.length > 0 ? `${l.width}x${l.length} mm` : `${l.width} mm continuous`
}

export class Hub {
  private nodes = new Map<string, LiveNode>()
  private browsers = new Set<WebSocket>()
  private timers: NodeJS.Timeout[] = []

  constructor(
    private db: Db,
    private config: Config,
    private geolocate: Geolocator,
    private log: { warn: (obj: unknown, msg?: string) => void; info: (obj: unknown, msg?: string) => void },
    private geoSubmit: GeoSubmitter | null = null,
  ) {}

  start(): void {
    this.timers.push(setInterval(() => this.pingNodes(), this.config.PING_INTERVAL_S * 1000))
    this.timers.push(setInterval(() => void this.expireJobs().catch(err => this.log.warn(err, 'job expiry failed')), 30_000))
  }

  async stop(): Promise<void> {
    for (const t of this.timers) clearInterval(t)
    for (const { socket } of this.nodes.values()) socket.close(1001, 'server shutting down')
    for (const socket of this.browsers) socket.close(1001, 'server shutting down')
    this.nodes.clear()
    this.browsers.clear()
  }

  // ── Reads ────────────────────────────────────────────────────────────────

  async listPrinters(): Promise<PrinterView[]> {
    const { rows } = await this.db.query<NodeRow>('select * from nodes order by lower(name)')
    return rows.map(toView)
  }

  async getPrinter(nodeId: string): Promise<PrinterView | null> {
    const { rows } = await this.db.query<NodeRow>('select * from nodes where id = $1', [nodeId])
    return rows[0] ? toView(rows[0]) : null
  }

  // Counters for the About tab: one row per printer, the pre-per-printer
  // global row as `unassigned`, and the sum of both as `total`.
  async getStats(): Promise<StatsView> {
    const cols = STAT_FIELDS.join(', ')
    const [legacy, perPrinter] = await Promise.all([
      this.db.query<Counts>(`select ${cols} from print_stats where id = 1`),
      this.db.query<Counts & { node_id: string }>(`select node_id, ${cols} from printer_stats`),
    ])
    const unassigned = legacy.rows[0] ?? zeroCounts()
    const printers: Record<string, Counts> = {}
    const total = { ...unassigned }
    for (const { node_id, ...counts } of perPrinter.rows) {
      printers[node_id] = counts
      for (const f of STAT_FIELDS) total[f] = (total[f] ?? 0) + (counts[f] ?? 0)
    }
    return { total, unassigned, printers }
  }

  isOnline(nodeId: string): boolean {
    return this.nodes.has(nodeId)
  }

  // ── Event log ────────────────────────────────────────────────────────────

  // One line per printer event, led by the printer's name so it is readable
  // in a plain journal view.
  private async printerName(nodeId: string): Promise<string> {
    const { rows } = await this.db.query<{ name: string }>('select name from nodes where id = $1', [nodeId])
    return rows[0]?.name ?? nodeId
  }

  private async event(nodeId: string, msg: string, extra: Record<string, unknown> = {}, level: 'info' | 'warn' = 'info'): Promise<void> {
    const printer = await this.printerName(nodeId)
    this.log[level]({ printer, nodeId, ...extra }, `[${printer}] ${msg}`)
  }

  private eventLater(nodeId: string, msg: string, extra: Record<string, unknown> = {}, level: 'info' | 'warn' = 'info'): void {
    void this.event(nodeId, msg, extra, level).catch(err => this.log.warn({ err, nodeId }, 'event log failed'))
  }

  // ── Browsers ─────────────────────────────────────────────────────────────

  async attachBrowser(socket: WebSocket): Promise<void> {
    this.browsers.add(socket)
    socket.on('close', () => this.browsers.delete(socket))
    socket.on('error', () => this.browsers.delete(socket))
    socket.send(JSON.stringify({ type: 'snapshot', printers: await this.listPrinters(), stats: await this.getStats() }))
  }

  broadcast(event: Record<string, unknown>): void {
    const text = JSON.stringify(event)
    for (const socket of this.browsers) if (socket.readyState === socket.OPEN) socket.send(text)
  }

  private async broadcastPrinter(nodeId: string): Promise<void> {
    const printer = await this.getPrinter(nodeId)
    if (printer) this.broadcast({ type: 'printer.updated', printer })
  }

  // ── Nodes ────────────────────────────────────────────────────────────────

  sendToNode(nodeId: string, msg: ServerMessage): boolean {
    const live = this.nodes.get(nodeId)
    if (!live || live.socket.readyState !== live.socket.OPEN) return false
    live.socket.send(JSON.stringify(envelopeFor(msg)))
    return true
  }

  async attachNode(nodeId: string, socket: WebSocket): Promise<void> {
    // One live connection per node: a reconnect replaces the old socket.
    const previous = this.nodes.get(nodeId)
    if (previous) previous.socket.close(4000, 'replaced by a newer connection')

    const live: LiveNode = { socket, missed: 0, uptimeSeen: false }
    this.nodes.set(nodeId, live)
    socket.on('pong', () => {
      live.missed = 0
    })
    // Handle a node's messages strictly in order: each one is async (DB
    // writes), and a status must never overtake the hello sent before it.
    let queue = Promise.resolve()
    socket.on('message', (data, isBinary) => {
      live.missed = 0
      if (isBinary) return
      const text = data.toString()
      queue = queue
        .then(() => this.onNodeText(nodeId, text))
        .catch(err => this.log.warn({ err, nodeId }, 'node message failed'))
    })
    socket.on('close', (code, reason) => {
      if (this.nodes.get(nodeId)?.socket !== socket) return
      this.nodes.delete(nodeId)
      const why = reason.toString() || (code === 1006 ? 'connection lost' : code === 1000 || code === 1005 ? 'closed by the printer' : `code ${code}`)
      this.eventLater(nodeId, `disconnected (${why})`, { code })
      void this.markOffline(nodeId).catch(err => this.log.warn({ err, nodeId }, 'mark offline failed'))
    })
    socket.on('error', err => this.eventLater(nodeId, 'connection error', { err }, 'warn'))

    const { rows } = await this.db.query<{ name: string }>(
      'update nodes set online = true, last_seen = now() where id = $1 returning name',
      [nodeId],
    )
    this.sendToNode(nodeId, {
      type: 'welcome',
      node_id: nodeId,
      name: rows[0]?.name ?? '',
      server_time: new Date().toISOString(),
      ping_interval_s: this.config.PING_INTERVAL_S,
    })
    await this.event(nodeId, previous ? 'reconnected (replacing its old connection)' : 'connected')
    await this.broadcastPrinter(nodeId)
    await this.offerPendingJobs(nodeId)
  }

  disconnectNode(nodeId: string, reason: string): void {
    const live = this.nodes.get(nodeId)
    if (!live) return
    this.nodes.delete(nodeId)
    live.socket.close(4001, reason)
  }

  private async markOffline(nodeId: string): Promise<void> {
    await this.db.query('update nodes set online = false, last_seen = now() where id = $1', [nodeId])
    await this.broadcastPrinter(nodeId)
  }

  private pingNodes(): void {
    for (const [nodeId, live] of this.nodes) {
      if (live.missed >= PING_MAX_MISSED) {
        this.eventLater(nodeId, `stopped answering pings (${live.missed} in a row), dropping the connection`, {}, 'warn')
        live.socket.terminate()
        continue
      }
      live.missed++
      try {
        live.socket.ping()
      } catch (err) {
        this.log.warn({ err, nodeId }, 'ping failed')
      }
    }
  }

  private async onNodeText(nodeId: string, text: string): Promise<void> {
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      await this.event(nodeId, 'sent invalid JSON', {}, 'warn')
      return
    }
    const parsed = NodeMessage.safeParse(json)
    if (!parsed.success) {
      await this.event(nodeId, 'sent an invalid message', { issues: parsed.error.issues.slice(0, 5) }, 'warn')
      return
    }
    await this.handleNodeMessage(nodeId, parsed.data)
  }

  async handleNodeMessage(nodeId: string, msg: NodeMessage): Promise<void> {
    switch (msg.type) {
      case 'hello': {
        const { rows: before } = await this.db.query<{ firmware: string | null; label: unknown; details: string | null }>(
          `select firmware, printer->'label' as label, details from nodes where id = $1`,
          [nodeId],
        )
        const prev = before[0]
        await this.db.query(
          `update nodes set firmware = $2, printer = coalesce($3, printer), last_seen = now(),
             firmware_env = coalesce($4, firmware_env), details = coalesce($5, details),
             -- A reconnect on the version an update was aiming for completes it.
             update_status = case when update_target is not null and update_target = $2 then 'done' else update_status end,
             update_message = case when update_target is not null and update_target = $2 then null else update_message end
           where id = $1`,
          [nodeId, msg.firmware, msg.printer ? JSON.stringify(msg.printer) : null, msg.firmware_env ?? null, msg.details ?? null],
        )
        if (prev) {
          if (prev.firmware && prev.firmware !== msg.firmware) {
            await this.event(nodeId, `firmware changed: ${prev.firmware} -> ${msg.firmware}`)
          }
          const label = msg.printer?.label
          if (label && labelText(prev.label) !== labelText(label)) {
            await this.event(nodeId, `label size changed: ${labelText(prev.label)} -> ${labelText(label)}`)
          }
          if (msg.details !== undefined && (prev.details ?? '') !== msg.details) {
            await this.event(nodeId, `details changed: "${prev.details ?? ''}" -> "${msg.details}"`)
          }
        }
        await this.applyNodeLocation(nodeId, msg)
        if (msg.name) await this.applyNodeSideName(nodeId, msg.name)
        await this.broadcastPrinter(nodeId)
        return
      }

      case 'status': {
        const live = this.nodes.get(nodeId)
        const uptime = msg.node?.uptime_s
        if (live && !live.uptimeSeen && uptime !== undefined) {
          live.uptimeSeen = true
          if (uptime < RESTART_UPTIME_S) await this.event(nodeId, `restarted (up ${uptime} s)`, { uptime_s: uptime })
        }
        const { rows: prevState } = await this.db.query<{ state: string }>('select state from nodes where id = $1', [nodeId])
        // idle <-> printing is already covered by the job lines.
        const notable = (state: string) => state === 'error' || state === 'paused'
        if (prevState[0] && prevState[0].state !== msg.state && (notable(prevState[0].state) || notable(msg.state))) {
          const err = msg.error ? `: ${msg.error.code}${msg.error.message ? ` (${msg.error.message})` : ''}` : ''
          await this.event(
            nodeId,
            `state ${prevState[0].state} -> ${msg.state}${err}`,
            msg.error ? { error: msg.error } : {},
            msg.state === 'error' ? 'warn' : 'info',
          )
        }
        await this.db.query(
          `update nodes set
             state = $2,
             error = $3,
             printer = coalesce($4, printer),
             roll = coalesce($5, roll),
             health = coalesce($6, health),
             last_seen = now()
           where id = $1`,
          [
            nodeId,
            msg.state,
            msg.error ? JSON.stringify(msg.error) : null,
            msg.printer ? JSON.stringify(msg.printer) : null,
            msg.roll ? JSON.stringify(msg.roll) : null,
            msg.node ? JSON.stringify(msg.node) : null,
          ],
        )
        if (msg.name) await this.applyNodeSideName(nodeId, msg.name)
        await this.broadcastPrinter(nodeId)
        return
      }

      case 'firmware.update.status':
        await this.event(
          nodeId,
          `firmware update ${msg.version}: ${msg.status}${msg.message ? ` (${msg.message})` : ''}`,
          {},
          msg.status === 'failed' ? 'warn' : 'info',
        )
        await this.db.query(
          `update nodes set update_status = $2, update_message = $3, update_at = now() where id = $1 and update_target is not null`,
          [nodeId, msg.status, msg.message ?? null],
        )
        await this.broadcastPrinter(nodeId)
        return

      case 'job.update':
        await this.updateJobFromNode(nodeId, msg.job_id, msg.status, msg.message ?? null)
        return

      case 'wifi.scan': {
        const providers = this.config.GEO_PROVIDER.join(',') || 'none'
        const scan = { aps: msg.aps.length, provider: providers }
        // A location set by hand wins over Wi-Fi anyway: skip the lookup and,
        // if enabled, give the scan and that location to beaconDB instead.
        const { rows: pinned } = await this.db.query<{ source: string; lat: number; lon: number }>(
          `select location_source as source, lat, lon from nodes
           where id = $1 and location_source in ('manual', 'node') and lat is not null and lon is not null`,
          [nodeId],
        )
        const pin = pinned[0]
        if (pin) {
          if (!this.geoSubmit) {
            await this.event(nodeId, 'wifi scan: location set by hand, lookup skipped', scan)
          } else if (msg.aps.length < 2) {
            await this.event(nodeId, `wifi scan: too few access points to submit to beaconDB (${msg.aps.length})`, scan)
          } else {
            try {
              await this.geoSubmit(msg.aps, { lat: pin.lat, lon: pin.lon })
              await this.event(nodeId, `wifi scan: submitted ${msg.aps.length} access points to beaconDB at ${pin.lat}, ${pin.lon}`, scan)
            } catch (err) {
              await this.event(nodeId, 'wifi scan: beaconDB submission failed', { ...scan, err }, 'warn')
            }
          }
          return
        }
        if (msg.aps.length < 2) {
          await this.event(nodeId, `wifi scan: too few access points to locate (${msg.aps.length}, need 2)`, scan)
          return
        }
        let geoError: unknown
        const fix = await this.geolocate(msg.aps).catch(err => {
          geoError = err
          return undefined
        })
        if (fix === undefined) {
          await this.event(nodeId, 'wifi scan: geolocation failed', { ...scan, err: geoError }, 'warn')
          return
        }
        if (!fix) {
          await this.event(
            nodeId,
            this.config.GEO_PROVIDER.length === 0
              ? 'wifi scan: geolocation is off (GEO_PROVIDER=none)'
              : `wifi scan: ${providers} found no location for these ${msg.aps.length} access points`,
            scan,
          )
          return
        }
        // A location pinned by hand in the web app always wins.
        const { rowCount } = await this.db.query(
          `update nodes set lat = $2, lon = $3, accuracy_m = $4, location_source = 'wifi', location_at = now()
           where id = $1 and coalesce(location_source, '') not in ('manual', 'node')`,
          [nodeId, fix.lat, fix.lon, fix.accuracy_m],
        )
        await this.event(
          nodeId,
          `wifi location ${fix.lat.toFixed(5)}, ${fix.lon.toFixed(5)} (±${Math.round(fix.accuracy_m)} m` +
            (fix.provider ? ` via ${fix.provider})` : ')') +
            (rowCount ? '' : ' ignored: location set manually'),
          { ...scan, lat: fix.lat, lon: fix.lon, accuracy_m: fix.accuracy_m },
        )
        if (rowCount) await this.broadcastPrinter(nodeId)
        return
      }
    }
  }

  // What the node says about its own position (AT+location / web UI): fixed
  // coordinates are kept as source 'node'; 'off' drops a Wi-Fi fix; 'auto'
  // hands control back to Wi-Fi. A location pinned in the web app always wins.
  private async applyNodeLocation(nodeId: string, msg: Extract<NodeMessage, { type: 'hello' }>): Promise<void> {
    const { rows } = await this.db.query<{ source: string | null; lat: number | null; lon: number | null }>(
      'select location_source as source, lat, lon from nodes where id = $1',
      [nodeId],
    )
    const prev = rows[0]
    if (msg.location_mode === 'fixed' && msg.location) {
      if (prev && prev.source !== 'manual' && (prev.source !== 'node' || prev.lat !== msg.location.lat || prev.lon !== msg.location.lon)) {
        await this.event(nodeId, `location set on the printer: ${msg.location.lat}, ${msg.location.lon}`)
      }
      await this.db.query(
        `update nodes set lat = $2, lon = $3, accuracy_m = null, location_source = 'node', location_at = now()
         where id = $1 and coalesce(location_source, '') <> 'manual'`,
        [nodeId, msg.location.lat, msg.location.lon],
      )
    } else if (msg.location_mode === 'off') {
      if (prev && prev.source !== 'manual' && prev.source !== null) await this.event(nodeId, 'location turned off on the printer')
      await this.db.query(
        `update nodes set lat = null, lon = null, accuracy_m = null, location_source = null, location_at = null
         where id = $1 and coalesce(location_source, '') <> 'manual'`,
        [nodeId],
      )
    } else if (msg.location_mode === 'auto') {
      if (prev?.source === 'node') await this.event(nodeId, 'location switched to Wi-Fi on the printer')
      await this.db.query(
        `update nodes set lat = null, lon = null, accuracy_m = null, location_source = null, location_at = null
         where id = $1 and location_source = 'node'`,
        [nodeId],
      )
    }
  }

  // Offers the node an image. The caller has already picked a catalog entry
  // that fits the node. Returns false when the node is offline.
  async startFirmwareUpdate(nodeId: string, image: { version: string; url: string; sha256: string; size: number }): Promise<boolean> {
    if (!this.sendToNode(nodeId, { type: 'firmware.update', ...image })) return false
    await this.db.query(
      `update nodes set update_target = $2, update_status = 'requested', update_message = null, update_at = now() where id = $1`,
      [nodeId, image.version],
    )
    await this.event(nodeId, `firmware update to ${image.version} requested`)
    await this.broadcastPrinter(nodeId)
    return true
  }

  // A rename done on the node itself (its own web UI). Accepted unless the
  // name is invalid or taken, in which case the node is told its real name.
  private async applyNodeSideName(nodeId: string, name: string): Promise<void> {
    const { rows } = await this.db.query<{ name: string }>('select name from nodes where id = $1', [nodeId])
    const current = rows[0]?.name
    if (current === undefined || current === name) return
    try {
      await this.renameNode(nodeId, name, { notifyNode: false })
    } catch (err) {
      if (!(err instanceof NameTakenError) && !(err instanceof RangeError)) throw err
      this.sendToNode(nodeId, { type: 'config.set', name: current })
    }
  }

  async renameNode(nodeId: string, name: string, opts: { notifyNode: boolean } = { notifyNode: true }): Promise<boolean> {
    if (!NAME_PATTERN.test(name)) throw new RangeError('Name must be 1-64 letters, digits, spaces, dots, dashes or underscores')
    const oldName = await this.printerName(nodeId)
    try {
      const { rowCount } = await this.db.query('update nodes set name = $2 where id = $1', [nodeId, name])
      if (!rowCount) return false
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new NameTakenError(name)
      throw err
    }
    if (opts.notifyNode) this.sendToNode(nodeId, { type: 'config.set', name })
    if (oldName !== name) {
      await this.event(nodeId, `renamed from "${oldName}"${opts.notifyNode ? '' : ' on the printer'}`, { oldName })
    }
    await this.broadcastPrinter(nodeId)
    return true
  }

  // null clears it, so the ZPL tab falls back to the site's default template.
  async setZplTemplate(nodeId: string, template: string | null): Promise<boolean> {
    const { rowCount } = await this.db.query('update nodes set zpl_template = $2 where id = $1', [nodeId, template])
    if (rowCount) await this.broadcastPrinter(nodeId)
    return Boolean(rowCount)
  }

  // Pushes a new label size to the node, which stores it and reports it back
  // in a hello. False when the node is offline (the size lives on the node).
  setNodeLabel(nodeId: string, width: number, length: number): boolean {
    const sent = this.sendToNode(nodeId, { type: 'config.set', label: { width, length } })
    if (sent) this.eventLater(nodeId, `label size ${labelText({ width, length })} sent to the printer`)
    return sent
  }

  async revokeNode(nodeId: string): Promise<boolean> {
    await this.event(nodeId, 'removed (pairing revoked)')
    const { rowCount } = await this.db.query('delete from nodes where id = $1', [nodeId])
    this.disconnectNode(nodeId, 'revoked')
    if (rowCount) this.broadcast({ type: 'printer.removed', node_id: nodeId })
    return Boolean(rowCount)
  }

  async setManualLocation(nodeId: string, lat: number, lon: number): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `update nodes set lat = $2, lon = $3, accuracy_m = null, location_source = 'manual', location_at = now() where id = $1`,
      [nodeId, lat, lon],
    )
    if (rowCount) await this.event(nodeId, `location pinned in the web app: ${lat}, ${lon}`)
    if (rowCount) await this.broadcastPrinter(nodeId)
    return Boolean(rowCount)
  }

  // Drops a manual pin; the next Wi-Fi scan from the node fills it in again.
  async clearManualLocation(nodeId: string): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `update nodes set lat = null, lon = null, accuracy_m = null, location_source = null, location_at = null
       where id = $1 and location_source = 'manual'`,
      [nodeId],
    )
    if (rowCount) await this.event(nodeId, 'location pin removed in the web app')
    if (rowCount) await this.broadcastPrinter(nodeId)
    return Boolean(rowCount)
  }

  // ── Jobs ─────────────────────────────────────────────────────────────────

  async createJob(input: {
    nodeId: string
    payloadType: PayloadType
    payload: Buffer
    copies: number
  }): Promise<{ job_id: string; status: string; expires_at: string }> {
    const id = newJobId()
    const sha = createHash('sha256').update(input.payload).digest('hex')
    const { rows } = await this.db.query<{ expires_at: Date }>(
      `insert into jobs (id, node_id, payload_type, payload, payload_sha256, copies, expires_at)
       values ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7))
       returning expires_at`,
      [id, input.nodeId, input.payloadType, input.payload, sha, input.copies, this.config.JOB_TTL_S],
    )
    const offered = await this.offerJob(id)
    if (!offered) {
      await this.event(input.nodeId, `job ${id} queued (printer offline)`, { jobId: id, payloadType: input.payloadType })
    }
    return { job_id: id, status: offered ? 'offered' : 'queued', expires_at: rows[0]!.expires_at.toISOString() }
  }

  async getJob(jobId: string): Promise<Record<string, unknown> | null> {
    const { rows } = await this.db.query(
      `select id as job_id, node_id, payload_type, octet_length(payload) as payload_size, copies, status, message,
              created_at, updated_at, expires_at
       from jobs where id = $1`,
      [jobId],
    )
    return rows[0] ?? null
  }

  async getJobPayload(nodeId: string, jobId: string): Promise<{ payload: Buffer; sha256: string; type: string } | null> {
    const { rows } = await this.db.query<{ payload: Buffer; payload_sha256: string; payload_type: string }>(
      `select payload, payload_sha256, payload_type from jobs
       where id = $1 and node_id = $2 and status not in ('done', 'failed', 'expired') and expires_at > now()`,
      [jobId, nodeId],
    )
    const row = rows[0]
    return row ? { payload: row.payload, sha256: row.payload_sha256, type: row.payload_type } : null
  }

  private async offerJob(jobId: string): Promise<boolean> {
    const { rows } = await this.db.query<{
      node_id: string
      payload_type: PayloadType
      payload_size: number
      payload_sha256: string
      copies: number
      expires_at: Date
    }>(
      `select node_id, payload_type, octet_length(payload) as payload_size, payload_sha256, copies, expires_at
       from jobs where id = $1`,
      [jobId],
    )
    const job = rows[0]
    if (!job) return false
    const sent = this.sendToNode(job.node_id, {
      type: 'job.offer',
      job_id: jobId,
      payload_type: job.payload_type,
      payload_encoding: 'binary',
      payload_size: Number(job.payload_size),
      payload_sha256: job.payload_sha256,
      payload_url: `${this.config.PUBLIC_URL}/api/node/jobs/${jobId}/payload`,
      copies: job.copies,
      expires_at: job.expires_at.toISOString(),
    })
    if (sent) {
      const bytes = Number(job.payload_size)
      const size = bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`
      await this.event(
        job.node_id,
        `job ${jobId} sent: ${job.payload_type}, ${size}, ${job.copies} cop${job.copies === 1 ? 'y' : 'ies'}`,
        { jobId, payloadType: job.payload_type, bytes: Number(job.payload_size), copies: job.copies },
      )
      await this.db.query(
        `update jobs set status = 'offered', offered_at = now(), updated_at = now() where id = $1 and status = 'queued'`,
        [jobId],
      )
      this.broadcast({ type: 'job.updated', job_id: jobId, node_id: job.node_id, status: 'offered' })
    }
    return sent
  }

  // On (re)connect, offer everything still waiting, including jobs offered
  // to a previous connection that never answered. Nodes dedupe by job_id.
  private async offerPendingJobs(nodeId: string): Promise<void> {
    const { rows } = await this.db.query<{ id: string }>(
      `select id from jobs where node_id = $1 and status in ('queued', 'offered') and expires_at > now() order by created_at`,
      [nodeId],
    )
    for (const { id } of rows) await this.offerJob(id)
  }

  private async updateJobFromNode(nodeId: string, jobId: string, status: JobStatus, message: string | null): Promise<void> {
    const { rowCount } = await this.db.query(
      `update jobs set status = $3, message = $4, updated_at = now()
       where id = $1 and node_id = $2 and status not in ('done', 'failed', 'expired')`,
      [jobId, nodeId, status, message],
    )
    if (rowCount && (status === 'done' || status === 'failed')) {
      await this.event(nodeId, `job ${jobId} ${status}${message ? `: ${message}` : ''}`, { jobId }, status === 'failed' ? 'warn' : 'info')
    }
    if (rowCount) this.broadcast({ type: 'job.updated', job_id: jobId, node_id: nodeId, status, message })
    if (rowCount && status === 'failed' && message && DOWNLOAD_FAILURE.test(message)) await this.retryJob(nodeId, jobId)
  }

  // Sends a job whose download failed again, as a new job: the node ignores a
  // job id it has seen before. Nothing was printed, so this can't print twice.
  // Queued if the node is offline by now; it is offered on reconnect.
  private async retryJob(nodeId: string, jobId: string): Promise<void> {
    const id = newJobId()
    const { rows } = await this.db.query<{ attempt: number }>(
      `insert into jobs (id, node_id, payload_type, payload, payload_sha256, copies, attempt, expires_at)
       select $1, node_id, payload_type, payload, payload_sha256, copies, attempt + 1, now() + make_interval(secs => $3)
       from jobs where id = $2 and node_id = $4 and attempt < $5
       returning attempt`,
      [id, jobId, this.config.JOB_TTL_S, nodeId, JOB_MAX_ATTEMPTS],
    )
    if (!rows[0]) {
      await this.event(nodeId, `job ${jobId} not retried: ${JOB_MAX_ATTEMPTS} attempts failed`, { jobId }, 'warn')
      return
    }
    await this.event(nodeId, `job ${jobId} retried as job ${id} (attempt ${rows[0].attempt} of ${JOB_MAX_ATTEMPTS})`, { jobId, retryJobId: id })
    if (!(await this.offerJob(id))) await this.event(nodeId, `job ${id} queued (printer offline)`, { jobId: id })
  }

  async expireJobs(): Promise<void> {
    const { rows } = await this.db.query<{ id: string; node_id: string }>(
      `update jobs set status = 'expired', message = 'Printer did not pick up the job in time', updated_at = now()
       where status in ('queued', 'offered') and expires_at <= now()
       returning id, node_id`,
    )
    for (const r of rows) {
      await this.event(r.node_id, `job ${r.id} expired: the printer did not pick it up in time`, { jobId: r.id }, 'warn')
      this.broadcast({ type: 'job.updated', job_id: r.id, node_id: r.node_id, status: 'expired' })
    }
    await this.db.query(`delete from jobs where created_at < now() - interval '30 days'`)
  }

  async resetStats(): Promise<void> {
    await this.db.query(
      `update print_stats set ${STAT_FIELDS.map(f => `${f} = 0`).join(', ')}, updated_at = now() where id = 1`,
    )
    await this.db.query('delete from printer_stats')
    this.broadcast({ type: 'stats.updated', stats: await this.getStats() })
  }

  // Called by the browser after a successful print, same as the
  // record_print() RPC it called on Supabase. Counted against the printer it
  // went to; without a node id (older clients) it goes to the global bucket.
  // Returns false if the node id is unknown.
  async recordPrint(kind: StatsKind, nodeId?: string): Promise<boolean> {
    // `column` comes from the fixed STATS_COLUMNS map, never from input.
    const column = STATS_COLUMNS[kind]
    if (nodeId === undefined) {
      const extra = column ? `, ${column} = ${column} + 1` : ''
      await this.db.query(`update print_stats set printed_total = printed_total + 1, updated_at = now()${extra} where id = 1`)
    } else {
      const { rowCount } = await this.db.query(
        `insert into printer_stats (node_id, printed_total${column ? `, ${column}` : ''})
         select id, 1${column ? ', 1' : ''} from nodes where id = $1
         on conflict (node_id) do update set printed_total = printer_stats.printed_total + 1,
           ${column ? `${column} = printer_stats.${column} + 1,` : ''} updated_at = now()`,
        [nodeId],
      )
      if (!rowCount) return false
    }
    this.broadcast({ type: 'stats.updated', stats: await this.getStats() })
    return true
  }
}

export function isStatsKind(value: unknown): value is StatsKind {
  return typeof value === 'string' && Object.hasOwn(STATS_COLUMNS, value)
}
