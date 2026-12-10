import pg from 'pg'
import WebSocket from 'ws'
import type { Config } from '../src/config.js'
import { loadConfig } from '../src/config.js'
import type { Geolocator, GeoSubmitter } from '../src/geolocate.js'
import { buildApp, type App } from '../src/server.js'

export const ADMIN = 'test-admin-token-0123456789'
export const DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://stikka@127.0.0.1:5433/stikka_test'

export interface TestServer extends App {
  base: string
  config: Config
}

export async function resetDb(): Promise<void> {
  const client = new pg.Client({ connectionString: DATABASE_URL })
  await client.connect()
  await client.query('drop schema public cascade; create schema public;')
  await client.end()
}

export async function startServer(geolocator?: Geolocator, geoSubmitter?: GeoSubmitter): Promise<TestServer> {
  await resetDb()
  const config = loadConfig({
    DATABASE_URL,
    ADMIN_TOKEN: ADMIN,
    DATA_DIR: `/tmp/stikka-test-${process.pid}`,
    PUBLIC_URL: 'http://127.0.0.1:1',
    PING_INTERVAL_S: '60',
  })
  const built = await buildApp(config, { geolocator, geoSubmitter: geoSubmitter ?? null, logger: false })
  await built.app.listen({ port: 0, host: '127.0.0.1' })
  const address = built.app.server.address()
  if (!address || typeof address === 'string') throw new Error('no address')
  const base = `http://127.0.0.1:${address.port}`
  // Payload URLs handed to nodes must point at the real test port.
  config.PUBLIC_URL = base
  return { ...built, base, config }
}

export async function api(
  server: TestServer,
  method: string,
  path: string,
  body?: unknown,
  token?: string,
): Promise<{ status: number; json: any }> {
  const res = await fetch(server.base + path, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  return { status: res.status, json: text ? JSON.parse(text) : null }
}

export async function enroll(server: TestServer, name?: string, chipId?: string) {
  const code = await api(server, 'POST', '/api/pairing-codes', name ? { name } : {}, ADMIN)
  const res = await api(server, 'POST', '/api/node/enroll', { code: code.json.code, chip_id: chipId, firmware: '1.0.0' })
  return res.json as { node_id: string; node_secret: string; name: string; ws_url: string }
}

// A WebSocket that buffers incoming JSON so tests can await specific messages.
export class Client {
  private queue: any[] = []
  private waiters: { match: (m: any) => boolean; resolve: (m: any) => void }[] = []
  closed: Promise<number>

  private constructor(public ws: WebSocket) {
    ws.on('message', data => {
      const msg = JSON.parse(data.toString())
      const i = this.waiters.findIndex(w => w.match(msg))
      if (i >= 0) this.waiters.splice(i, 1)[0]!.resolve(msg)
      else this.queue.push(msg)
    })
    this.closed = new Promise(resolve => ws.on('close', code => resolve(code)))
  }

  static open(url: string, headers: Record<string, string> = {}): Promise<Client> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers })
      const client = new Client(ws)
      ws.once('open', () => resolve(client))
      ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)))
      ws.once('error', reject)
    })
  }

  next(match: (m: any) => boolean = () => true, timeoutMs = 3000): Promise<any> {
    const i = this.queue.findIndex(match)
    if (i >= 0) return Promise.resolve(this.queue.splice(i, 1)[0])
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for message')), timeoutMs)
      this.waiters.push({
        match,
        resolve: m => {
          clearTimeout(timer)
          resolve(m)
        },
      })
    })
  }

  send(msg: Record<string, unknown>): void {
    this.ws.send(JSON.stringify({ v: 1, id: crypto.randomUUID(), ts: new Date().toISOString(), ...msg }))
  }

  close(): void {
    this.ws.close()
  }
}

export function connectNode(server: TestServer, node: { node_id: string; node_secret: string }): Promise<Client> {
  return Client.open(server.base.replace('http', 'ws') + '/api/node/ws', {
    authorization: `Bearer ${node.node_id}.${node.node_secret}`,
  })
}

export function connectBrowser(server: TestServer): Promise<Client> {
  return Client.open(server.base.replace('http', 'ws') + '/api/ws')
}
