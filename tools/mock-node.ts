// A software stand-in for an ESP32 node, speaking the same protocol the
// firmware will. Prints land as files instead of on paper.
//
//   npm run mock-node -- --server http://localhost:3000 --code ABC-123
//   npm run mock-node -- --server http://localhost:3000        (reuses saved credentials)
//
// Options: --creds <file> (default .mock-node.json), --out <dir> (default
// mock-prints), --roll ok|low|empty|none, --protocol zpl|ql|seiko

import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import WebSocket from 'ws'

const { values: args } = parseArgs({
  options: {
    server: { type: 'string', default: 'http://localhost:3000' },
    code: { type: 'string' },
    creds: { type: 'string', default: '.mock-node.json' },
    out: { type: 'string', default: 'mock-prints' },
    roll: { type: 'string', default: 'none' },
    protocol: { type: 'string', default: 'zpl' },
  },
})

interface Creds {
  node_id: string
  node_secret: string
  name: string
  ws_url: string
}

const FIRMWARE = 'mock-1.0.0'
const CHIP_ID = 'mock' + createHash('sha256').update(path.resolve(args.creds!)).digest('hex').slice(0, 8)

let name = ''
let state: 'idle' | 'printing' = 'idle'

function log(...parts: unknown[]): void {
  console.log(new Date().toISOString(), ...parts)
}

async function getCreds(): Promise<Creds> {
  if (args.code) {
    const res = await fetch(`${args.server}/api/node/enroll`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: args.code, chip_id: CHIP_ID, firmware: FIRMWARE }),
    })
    if (!res.ok) throw new Error(`Enrollment failed: HTTP ${res.status} ${await res.text()}`)
    const creds = (await res.json()) as Creds
    await writeFile(args.creds!, JSON.stringify(creds, null, 2))
    log(`Enrolled as "${creds.name}" (${creds.node_id}), credentials saved to ${args.creds}`)
    return creds
  }
  try {
    return JSON.parse(await readFile(args.creds!, 'utf8')) as Creds
  } catch {
    throw new Error(`No saved credentials in ${args.creds}; pass --code with a pairing code from the web app`)
  }
}

function envelope(msg: Record<string, unknown>): string {
  return JSON.stringify({ v: 1, id: crypto.randomUUID(), ts: new Date().toISOString(), ...msg })
}

function roll() {
  return args.roll === 'none' ? { state: 'ok', source: 'default' } : { state: args.roll, source: 'sensor' }
}

function connect(creds: Creds, attempt = 0): void {
  const auth = `Bearer ${creds.node_id}.${creds.node_secret}`
  const ws = new WebSocket(creds.ws_url, { headers: { authorization: auth } })
  let statusTimer: NodeJS.Timeout | undefined

  const send = (msg: Record<string, unknown>) => ws.readyState === ws.OPEN && ws.send(envelope(msg))
  const sendStatus = () =>
    send({ type: 'status', name, state, error: null, roll: roll(), node: { firmware: FIRMWARE, uptime_s: Math.round(process.uptime()) } })

  ws.on('open', () => {
    attempt = 0
    log('Connected')
    send({ type: 'hello', firmware: FIRMWARE, chip_id: CHIP_ID, printer: { protocol: args.protocol, method: 'network', connected: true, dpi: 203 } })
    sendStatus()
    // Made-up access points so a configured geolocation provider has something to chew on.
    send({ type: 'wifi.scan', aps: [{ bssid: '02:00:00:00:00:01', rssi: -50 }, { bssid: '02:00:00:00:00:02', rssi: -70 }] })
    statusTimer = setInterval(sendStatus, 60_000)
  })

  ws.on('message', async data => {
    const msg = JSON.parse(data.toString())
    switch (msg.type) {
      case 'welcome':
        name = msg.name
        log(`Server calls this node "${name}"`)
        break
      case 'config.set':
        if (msg.name) {
          name = msg.name
          log(`Renamed to "${name}"`)
        }
        break
      case 'status.request':
        sendStatus()
        break
      case 'job.offer': {
        log(`Job ${msg.job_id}: ${msg.payload_type}, ${msg.payload_size} bytes`)
        send({ type: 'job.update', job_id: msg.job_id, status: 'downloading' })
        try {
          const res = await fetch(msg.payload_url, { headers: { authorization: auth } })
          if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`)
          const bytes = Buffer.from(await res.arrayBuffer())
          if (createHash('sha256').update(bytes).digest('hex') !== msg.payload_sha256) throw new Error('checksum mismatch')
          state = 'printing'
          send({ type: 'job.update', job_id: msg.job_id, status: 'printing' })
          sendStatus()
          const ext = msg.payload_type === 'zpl' ? 'zpl' : msg.payload_type === 'image' ? 'png' : 'bin'
          await mkdir(args.out!, { recursive: true })
          const file = path.join(args.out!, `${msg.job_id}.${ext}`)
          await writeFile(file, bytes)
          log(`Job ${msg.job_id}: written to ${file}`)
          send({ type: 'job.update', job_id: msg.job_id, status: 'done' })
        } catch (err) {
          log(`Job ${msg.job_id} failed:`, (err as Error).message)
          send({ type: 'job.update', job_id: msg.job_id, status: 'failed', message: (err as Error).message })
        } finally {
          state = 'idle'
          sendStatus()
        }
        break
      }
    }
  })

  ws.on('unexpected-response', (_req, res) => {
    log(`Server refused the connection: HTTP ${res.statusCode}`)
    if (res.statusCode === 401) {
      log('Credentials are no longer valid (revoked or re-paired). Re-enroll with --code.')
      process.exit(1)
    }
  })

  ws.on('close', () => {
    clearInterval(statusTimer)
    const delay = Math.min(60, 2 ** attempt)
    log(`Disconnected, retrying in ${delay}s`)
    setTimeout(() => connect(creds, attempt + 1), delay * 1000)
  })
  ws.on('error', err => log('Socket error:', err.message))
}

connect(await getCreds())
