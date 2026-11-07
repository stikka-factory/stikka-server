// Live state: which nodes are connected, which browsers are listening, and
// the operations that change node/job state and fan the change out to both.

import { createHash } from 'node:crypto'
import type { WebSocket } from 'ws'
import type { Config } from './config.js'
import type { Db } from './db.js'
import type { Geolocator } from './geolocate.js'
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
  dino: 'printed_dinos',
  upload: 'printed_uploaded_images',
  webcam: 'printed_webcam_images',
  none: 'printed_without_image',
}

export type StatsKind = keyof typeof STATS_COLUMNS

interface LiveNode {
  socket: WebSocket
  alive: boolean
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

  async getStats(): Promise<Record<string, unknown>> {
    const { rows } = await this.db.query('select * from print_stats where id = 1')
    const { id: _id, ...stats } = rows[0] ?? {}
    return stats
  }

  isOnline(nodeId: string): boolean {
    return this.nodes.has(nodeId)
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

    const live: LiveNode = { socket, alive: true }
    this.nodes.set(nodeId, live)
    socket.on('pong', () => {
      live.alive = true
    })
    // Handle a node's messages strictly in order: each one is async (DB
    // writes), and a status must never overtake the hello sent before it.
    let queue = Promise.resolve()
    socket.on('message', (data, isBinary) => {
      if (isBinary) return
      const text = data.toString()
      queue = queue
        .then(() => this.onNodeText(nodeId, text))
        .catch(err => this.log.warn({ err, nodeId }, 'node message failed'))
    })
    socket.on('close', () => {
      if (this.nodes.get(nodeId)?.socket !== socket) return
      this.nodes.delete(nodeId)
      void this.markOffline(nodeId).catch(err => this.log.warn({ err, nodeId }, 'mark offline failed'))
    })
    socket.on('error', err => this.log.warn({ err, nodeId }, 'node socket error'))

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
      // Two missed pings in a row (no pong since the previous round) and the
      // node is considered gone.
      if (!live.alive) {
        live.socket.terminate()
        continue
      }
      live.alive = false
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
      this.log.warn({ nodeId }, 'node sent invalid JSON')
      return
    }
    const parsed = NodeMessage.safeParse(json)
    if (!parsed.success) {
      this.log.warn({ nodeId, issues: parsed.error.issues.slice(0, 5) }, 'node sent an invalid message')
      return
    }
    await this.handleNodeMessage(nodeId, parsed.data)
  }

  async handleNodeMessage(nodeId: string, msg: NodeMessage): Promise<void> {
    switch (msg.type) {
      case 'hello':
        await this.db.query(
          `update nodes set firmware = $2, printer = coalesce($3, printer), last_seen = now() where id = $1`,
          [nodeId, msg.firmware, msg.printer ? JSON.stringify(msg.printer) : null],
        )
        if (msg.name) await this.applyNodeSideName(nodeId, msg.name)
        await this.broadcastPrinter(nodeId)
        return

      case 'status':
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

      case 'job.update':
        await this.updateJobFromNode(nodeId, msg.job_id, msg.status, msg.message ?? null)
        return

      case 'wifi.scan': {
        const fix = await this.geolocate(msg.aps).catch(err => {
          this.log.warn({ err, nodeId }, 'geolocation failed')
          return null
        })
        if (!fix) return
        // A location pinned by hand in the web app always wins.
        const { rowCount } = await this.db.query(
          `update nodes set lat = $2, lon = $3, accuracy_m = $4, location_source = 'wifi', location_at = now()
           where id = $1 and coalesce(location_source, '') <> 'manual'`,
          [nodeId, fix.lat, fix.lon, fix.accuracy_m],
        )
        if (rowCount) await this.broadcastPrinter(nodeId)
        return
      }
    }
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
    try {
      const { rowCount } = await this.db.query('update nodes set name = $2 where id = $1', [nodeId, name])
      if (!rowCount) return false
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new NameTakenError(name)
      throw err
    }
    if (opts.notifyNode) this.sendToNode(nodeId, { type: 'config.set', name })
    await this.broadcastPrinter(nodeId)
    return true
  }

  async revokeNode(nodeId: string): Promise<boolean> {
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
    if (rowCount) this.broadcast({ type: 'job.updated', job_id: jobId, node_id: nodeId, status, message })
  }

  async expireJobs(): Promise<void> {
    const { rows } = await this.db.query<{ id: string; node_id: string }>(
      `update jobs set status = 'expired', message = 'Printer did not pick up the job in time', updated_at = now()
       where status in ('queued', 'offered') and expires_at <= now()
       returning id, node_id`,
    )
    for (const r of rows) this.broadcast({ type: 'job.updated', job_id: r.id, node_id: r.node_id, status: 'expired' })
    await this.db.query(`delete from jobs where created_at < now() - interval '30 days'`)
  }

  async resetStats(): Promise<void> {
    await this.db.query(
      `update print_stats set printed_total = 0, printed_cats = 0, printed_dogs = 0, printed_dinos = 0,
         printed_uploaded_images = 0, printed_webcam_images = 0, printed_without_image = 0, updated_at = now() where id = 1`,
    )
    this.broadcast({ type: 'stats.updated', stats: await this.getStats() })
  }

  // Called by the browser after a successful print, same as the
  // record_print() RPC it called on Supabase.
  async recordPrint(kind: StatsKind): Promise<void> {
    const column = STATS_COLUMNS[kind]
    // `column` comes from the fixed STATS_COLUMNS map, never from input.
    const extra = column ? `, ${column} = ${column} + 1` : ''
    await this.db.query(`update print_stats set printed_total = printed_total + 1, updated_at = now()${extra} where id = 1`)
    this.broadcast({ type: 'stats.updated', stats: await this.getStats() })
  }
}

export function isStatsKind(value: unknown): value is StatsKind {
  return typeof value === 'string' && value in STATS_COLUMNS
}
