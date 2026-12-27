import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AccessPoint } from '../src/protocol.js'
import { decodePayload } from '../src/routes/api.js'
import { ADMIN, api, connectBrowser, connectNode, enroll, startServer, type TestServer } from './helpers.js'

let server: TestServer
let geoCalls: AccessPoint[][]
let geoSubmits: { aps: AccessPoint[]; position: { lat: number; lon: number } }[]

beforeEach(async () => {
  geoCalls = []
  geoSubmits = []
  server = await startServer(
    async aps => {
      geoCalls.push(aps)
      return { lat: 47.37, lon: 8.54, accuracy_m: 30 }
    },
    async (aps, position) => {
      geoSubmits.push({ aps, position })
    },
  )
})

afterEach(async () => {
  await server.app.close()
})

describe('enrollment', () => {
  it('creates a pairing code without needing the admin token', async () => {
    const res = await api(server, 'POST', '/api/pairing-codes', { name: 'front-desk' })
    expect(res.status).toBe(201)
    expect(res.json.code).toMatch(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/)
  })

  it('exchanges a code once for a node secret and the chosen name', async () => {
    const code = (await api(server, 'POST', '/api/pairing-codes', { name: 'front-desk' }, ADMIN)).json.code as string
    // Typed sloppily on the node: lower case, no dash.
    const sloppy = code.toLowerCase().replace('-', '')
    const res = await api(server, 'POST', '/api/node/enroll', { code: sloppy, chip_id: 'aabbcc112233' })
    expect(res.status).toBe(200)
    expect(res.json.name).toBe('front-desk')
    expect(res.json.node_secret.length).toBeGreaterThan(40)
    expect(res.json.ws_url).toBe(server.base.replace('http', 'ws') + '/api/node/ws')

    const again = await api(server, 'POST', '/api/node/enroll', { code })
    expect(again.status).toBe(403)
  })

  it('rejects unknown codes', async () => {
    expect((await api(server, 'POST', '/api/node/enroll', { code: 'ABC-DEF' })).status).toBe(403)
    expect((await api(server, 'POST', '/api/node/enroll', { code: '!!' })).status).toBe(400)
  })

  it('keeps identity and name when the same board re-pairs, and retires the old secret', async () => {
    const first = await enroll(server, 'lab', 'chip-1')
    const second = await enroll(server, undefined, 'chip-1')
    expect(second.node_id).toBe(first.node_id)
    expect(second.name).toBe('lab')
    await expect(connectNode(server, first)).rejects.toThrow('HTTP 401')
    const node = await connectNode(server, second)
    await node.next(m => m.type === 'welcome')
    node.close()
  })

  it('keeps the name already set on the node over the pairing code\'s and the default', async () => {
    const enrollAs = async (code: string, name?: string) => {
      const res = await fetch(`${server.base}/api/node/enroll`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, chip_id: 'aabbccddeeff', name }),
      })
      return res.json() as Promise<{ node_id: string; name: string }>
    }
    const code = async (name?: string) => (await api(server, 'POST', '/api/pairing-codes', name ? { name } : {})).json.code as string
    const first = await enrollAs(await code('from-code'), 'lobby')
    expect(first.name).toBe('lobby')
    // Re-commissioned under a new name: the same board keeps its identity, takes the new name.
    const again = await enrollAs(await code(), 'lobby-2nd-floor')
    expect(again).toMatchObject({ node_id: first.node_id, name: 'lobby-2nd-floor' })
    // Without a name from the node the pairing code's name is still used.
    const other = await fetch(`${server.base}/api/node/enroll`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: await code('from-code'), chip_id: '112233445566' }),
    })
    expect((await other.json()).name).toBe('from-code')
  })

  it('makes default names unique', async () => {
    const a = await enroll(server, 'printer')
    const b = await enroll(server, 'printer')
    expect(a.name).toBe('printer')
    expect(b.name).toBe('printer-2')
  })
})

describe('node connection', () => {
  it('refuses a bad token before the upgrade', async () => {
    const node = await enroll(server, 'n1')
    await expect(connectNode(server, { node_id: node.node_id, node_secret: 'nope' })).rejects.toThrow('HTTP 401')
  })

  it('welcomes the node and relays hello and status to browsers', async () => {
    const creds = await enroll(server, 'front-desk')
    const browser = await connectBrowser(server)
    const snapshot = await browser.next(m => m.type === 'snapshot')
    expect(snapshot.printers).toHaveLength(1)
    expect(snapshot.printers[0].state).toBe('offline')

    const node = await connectNode(server, creds)
    const welcome = await node.next(m => m.type === 'welcome')
    expect(welcome).toMatchObject({ v: 1, node_id: creds.node_id, name: 'front-desk' })

    node.send({ type: 'hello', firmware: '1.4.0', printer: { protocol: 'zpl', method: 'network', connected: true, dpi: 203 } })
    node.send({
      type: 'status',
      state: 'idle',
      error: null,
      roll: { state: 'low', source: 'sensor' },
      node: { firmware: '1.4.0', rssi_dbm: -61 },
    })
    const update = await browser.next(m => m.type === 'printer.updated' && m.printer.roll?.state === 'low')
    expect(update.printer).toMatchObject({
      name: 'front-desk',
      online: true,
      state: 'idle',
      firmware: '1.4.0',
      printer: { protocol: 'zpl', dpi: 203 },
      roll: { state: 'low', source: 'sensor' },
    })

    node.close()
    const offline = await browser.next(m => m.type === 'printer.updated' && m.printer.online === false)
    expect(offline.printer.state).toBe('offline')
    browser.close()
  })

  it('defaults roll status to ok for a node without a sensor', async () => {
    const creds = await enroll(server, 'no-sensor')
    const printers = (await api(server, 'GET', '/api/printers')).json.printers
    expect(printers.find((p: any) => p.node_id === creds.node_id).roll).toEqual({ state: 'ok', source: 'default' })
  })

  it('drops a node only after three ping rounds without a sign of life', async () => {
    const creds = await enroll(server, 'p1')
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')
    let closed = false
    void node.closed.then(() => (closed = true))
    const ping = () => (server.hub as any).pingNodes()

    // Back to back, so no pong can arrive in between: three rounds are tolerated.
    ping(); ping(); ping()
    await new Promise(r => setTimeout(r, 200))
    expect(closed).toBe(false)

    // The pongs above reset the count; four silent rounds drop the node.
    ping(); ping(); ping(); ping()
    expect(await node.closed).toBe(1006)
  })

  it('ignores invalid messages without dropping the connection', async () => {
    const creds = await enroll(server, 'n1')
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')
    node.ws.send('not json')
    node.send({ type: 'status', state: 'exploded' })
    node.send({ type: 'status', state: 'printing' })
    await new Promise(r => setTimeout(r, 200))
    const printer = (await api(server, 'GET', '/api/printers')).json.printers[0]
    expect(printer.state).toBe('printing')
    node.close()
  })
})

describe('jobs', () => {
  it('offers a job, serves its payload to the right node only, and tracks status', async () => {
    const creds = await enroll(server, 'p1')
    const other = await enroll(server, 'p2')
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')

    const zpl = '^XA^FO50,50^FDHello^FS^XZ'
    const created = await api(server, 'POST', '/api/jobs', {
      node_id: creds.node_id,
      payload_type: 'zpl',
      payload_encoding: 'utf8',
      payload: zpl,
    })
    expect(created.status).toBe(202)
    expect(created.json.status).toBe('offered')

    const offer = await node.next(m => m.type === 'job.offer')
    expect(offer).toMatchObject({
      job_id: created.json.job_id,
      payload_type: 'zpl',
      payload_encoding: 'binary',
      payload_size: zpl.length,
      payload_sha256: createHash('sha256').update(zpl).digest('hex'),
      copies: 1,
    })

    const auth = (c: typeof creds) => ({ authorization: `Bearer ${c.node_id}.${c.node_secret}` })
    const bytes = await fetch(offer.payload_url, { headers: auth(creds) })
    expect(bytes.status).toBe(200)
    expect(await bytes.text()).toBe(zpl)
    expect((await fetch(offer.payload_url, { headers: auth(other) })).status).toBe(404)
    expect((await fetch(offer.payload_url)).status).toBe(401)

    node.send({ type: 'job.update', job_id: offer.job_id, status: 'done' })
    await new Promise(r => setTimeout(r, 200))
    expect((await api(server, 'GET', `/api/jobs/${offer.job_id}`)).json.status).toBe('done')
    // Finished jobs can't be downloaded again.
    expect((await fetch(offer.payload_url, { headers: auth(creds) })).status).toBe(404)

    node.close()
  })

  it('queues a job for an offline node and offers it on connect', async () => {
    const creds = await enroll(server, 'p1')
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
    const created = await api(server, 'POST', '/api/jobs', {
      node_id: creds.node_id,
      payload_type: 'image',
      payload_encoding: 'data_url',
      payload: `data:image/png;base64,${png.toString('base64')}`,
    })
    expect(created.json.status).toBe('queued')

    const node = await connectNode(server, creds)
    const offer = await node.next(m => m.type === 'job.offer')
    expect(offer.job_id).toBe(created.json.job_id)
    const res = await fetch(offer.payload_url, { headers: { authorization: `Bearer ${creds.node_id}.${creds.node_secret}` } })
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await res.arrayBuffer())).toEqual(png)
    node.close()
  })

  it('expires jobs nobody picked up', async () => {
    const creds = await enroll(server, 'p1')
    const created = await api(server, 'POST', '/api/jobs', {
      node_id: creds.node_id,
      payload_type: 'zpl',
      payload_encoding: 'utf8',
      payload: '^XA^XZ',
    })
    await server.db.query(`update jobs set expires_at = now() - interval '1 second'`)
    await server.hub.expireJobs()
    expect((await api(server, 'GET', `/api/jobs/${created.json.job_id}`)).json.status).toBe('expired')
  })

  it('sends a job again as a new job when its download fails, up to three attempts', async () => {
    const creds = await enroll(server, 'p1')
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')
    const created = await api(server, 'POST', '/api/jobs', {
      node_id: creds.node_id,
      payload_type: 'zpl',
      payload_encoding: 'utf8',
      payload: '^XA^FDretry^FS^XZ',
    })
    const first = await node.next(m => m.type === 'job.offer')
    node.send({ type: 'job.update', job_id: first.job_id, status: 'failed', message: 'download incomplete (3/17 bytes)' })
    const second = await node.next(m => m.type === 'job.offer')
    expect(second.job_id).not.toBe(first.job_id)
    expect(second.payload_sha256).toBe(first.payload_sha256)
    expect((await api(server, 'GET', `/api/jobs/${created.json.job_id}`)).json.status).toBe('failed')

    // The retry can be downloaded although the original has failed.
    const auth = { authorization: `Bearer ${creds.node_id}.${creds.node_secret}` }
    expect(await (await fetch(second.payload_url, { headers: auth })).text()).toBe('^XA^FDretry^FS^XZ')

    node.send({ type: 'job.update', job_id: second.job_id, status: 'failed', message: 'download failed: HTTP -1' })
    const third = await node.next(m => m.type === 'job.offer')
    node.send({ type: 'job.update', job_id: third.job_id, status: 'failed', message: 'download failed: HTTP -11' })
    await expect(node.next(m => m.type === 'job.offer', 400)).rejects.toThrow('timed out')
    const { rows } = await server.db.query('select attempt, status from jobs order by attempt')
    expect(rows).toEqual([
      { attempt: 1, status: 'failed' },
      { attempt: 2, status: 'failed' },
      { attempt: 3, status: 'failed' },
    ])
    node.close()
  })

  it('does not retry a job that failed at the printer', async () => {
    const creds = await enroll(server, 'p1')
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')
    await api(server, 'POST', '/api/jobs', { node_id: creds.node_id, payload_type: 'zpl', payload_encoding: 'utf8', payload: '^XA^XZ' })
    const offer = await node.next(m => m.type === 'job.offer')
    node.send({ type: 'job.update', job_id: offer.job_id, status: 'failed', message: 'printer reported an error' })
    await expect(node.next(m => m.type === 'job.offer', 400)).rejects.toThrow('timed out')
    node.close()
  })

  it('queues a retry for a node that went offline and offers it on reconnect', async () => {
    const creds = await enroll(server, 'p1')
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')
    await api(server, 'POST', '/api/jobs', { node_id: creds.node_id, payload_type: 'zpl', payload_encoding: 'utf8', payload: '^XA^XZ' })
    const offer = await node.next(m => m.type === 'job.offer')
    node.close()
    await node.closed
    await new Promise(r => setTimeout(r, 100))
    // The failure report is handled after the connection is gone, so the retry can't be offered yet.
    await server.hub.handleNodeMessage(creds.node_id, { type: 'job.update', job_id: offer.job_id, status: 'failed', message: 'download incomplete (1/6 bytes)' } as any)
    const { rows } = await server.db.query(`select status from jobs where attempt = 2`)
    expect(rows).toEqual([{ status: 'queued' }])
    const again = await connectNode(server, creds)
    const retried = await again.next(m => m.type === 'job.offer')
    expect(retried.job_id).not.toBe(offer.job_id)
    again.close()
  })

  it('rejects unknown printers and bad payloads', async () => {
    const creds = await enroll(server, 'p1')
    const base = { payload_type: 'zpl', payload_encoding: 'utf8', payload: '^XA^XZ' }
    expect((await api(server, 'POST', '/api/jobs', { ...base, node_id: 'node_missing' })).status).toBe(404)
    expect(
      (await api(server, 'POST', '/api/jobs', { ...base, node_id: creds.node_id, payload_encoding: 'data_url' })).status,
    ).toBe(400)
  })
})

describe('label size', () => {
  it('pushes a new label size to an online node, admin only', async () => {
    const creds = await enroll(server, 'p1')
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')
    const url = `/api/printers/${creds.node_id}/label`

    expect((await api(server, 'PUT', url, { width: 40, length: 30 })).status).toBe(401)
    expect((await api(server, 'PUT', url, { width: 0, length: 30 }, ADMIN)).status).toBe(400)
    expect((await api(server, 'PUT', url, { width: 40, length: 30 }, ADMIN)).status).toBe(202)
    expect(await node.next(m => m.type === 'config.set')).toMatchObject({ label: { width: 40, length: 30 } })
    node.close()
  })

  it('refuses while the node is offline', async () => {
    const creds = await enroll(server, 'p1')
    expect((await api(server, 'PUT', `/api/printers/${creds.node_id}/label`, { width: 40, length: 30 }, ADMIN)).status).toBe(409)
  })
})

describe('names', () => {
  it('renames from the web app and pushes the new name to the node', async () => {
    const creds = await enroll(server, 'old')
    await enroll(server, 'taken')
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')

    expect((await api(server, 'PATCH', `/api/printers/${creds.node_id}`, { name: 'new' })).status).toBe(401)
    const res = await api(server, 'PATCH', `/api/printers/${creds.node_id}`, { name: 'Front Desk' }, ADMIN)
    expect(res.json.name).toBe('Front Desk')
    expect(await node.next(m => m.type === 'config.set')).toMatchObject({ name: 'Front Desk' })

    expect((await api(server, 'PATCH', `/api/printers/${creds.node_id}`, { name: 'TAKEN' }, ADMIN)).status).toBe(409)
    expect((await api(server, 'PATCH', `/api/printers/${creds.node_id}`, { name: 'bad/name' }, ADMIN)).status).toBe(400)
    node.close()
  })

  it('accepts a rename made on the node, unless the name is taken', async () => {
    const creds = await enroll(server, 'node-a')
    await enroll(server, 'node-b')
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')

    node.send({ type: 'status', state: 'idle', name: 'node-c' })
    await new Promise(r => setTimeout(r, 200))
    expect((await api(server, 'GET', '/api/printers')).json.printers.map((p: any) => p.name)).toContain('node-c')

    node.send({ type: 'status', state: 'idle', name: 'node-b' })
    expect(await node.next(m => m.type === 'config.set')).toMatchObject({ name: 'node-c' })
    node.close()
  })
})

describe('location', () => {
  const aps = [
    { bssid: 'a4:2b:b0:11:22:33', rssi: -48, channel: 6 },
    { bssid: '3c:84:6a:44:55:66', rssi: -71 },
  ]

  it('fills in coordinates from a Wi-Fi scan', async () => {
    const creds = await enroll(server, 'p1')
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')
    node.send({ type: 'wifi.scan', aps })
    await new Promise(r => setTimeout(r, 200))
    expect(geoCalls).toEqual([aps])
    const printer = (await api(server, 'GET', '/api/printers')).json.printers[0]
    expect(printer.location).toMatchObject({ lat: 47.37, lon: 8.54, accuracy_m: 30, source: 'wifi' })
    node.close()
  })

  it('keeps a manual pin over later Wi-Fi fixes until it is cleared', async () => {
    const creds = await enroll(server, 'p1')
    await api(server, 'PUT', `/api/printers/${creds.node_id}/location`, { lat: 1, lon: 2 }, ADMIN)
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')
    node.send({ type: 'wifi.scan', aps })
    await new Promise(r => setTimeout(r, 200))
    let printer = (await api(server, 'GET', '/api/printers')).json.printers[0]
    expect(printer.location).toMatchObject({ lat: 1, lon: 2, source: 'manual' })

    await api(server, 'DELETE', `/api/printers/${creds.node_id}/location`, undefined, ADMIN)
    node.send({ type: 'wifi.scan', aps })
    await new Promise(r => setTimeout(r, 200))
    printer = (await api(server, 'GET', '/api/printers')).json.printers[0]
    expect(printer.location).toMatchObject({ lat: 47.37, source: 'wifi' })
    node.close()
  })

  it('submits a pinned printer\'s scan to beaconDB instead of looking it up', async () => {
    const creds = await enroll(server, 'p1')
    await api(server, 'PUT', `/api/printers/${creds.node_id}/location`, { lat: 46.5, lon: 7.25 }, ADMIN)
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')
    node.send({ type: 'wifi.scan', aps })
    await new Promise(r => setTimeout(r, 200))
    expect(geoCalls).toEqual([])
    expect(geoSubmits).toEqual([{ aps, position: { lat: 46.5, lon: 7.25 } }])
    node.close()
  })
})

describe('details and node-side location', () => {
  it('shows the details a node reports and keeps them across a hello without any', async () => {
    const creds = await enroll(server, 'p1')
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')
    node.send({ type: 'hello', firmware: '1.0.0', details: 'Front desk' })
    await new Promise(r => setTimeout(r, 150))
    expect((await api(server, 'GET', '/api/printers')).json.printers[0].details).toBe('Front desk')
    node.send({ type: 'hello', firmware: '1.0.0' })
    await new Promise(r => setTimeout(r, 150))
    expect((await api(server, 'GET', '/api/printers')).json.printers[0].details).toBe('Front desk')
    node.send({ type: 'hello', firmware: '1.0.0', details: '' })
    await new Promise(r => setTimeout(r, 150))
    expect((await api(server, 'GET', '/api/printers')).json.printers[0].details).toBe('')
    node.close()
  })

  it('takes fixed coordinates from the node, which beat Wi-Fi but not a manual pin', async () => {
    const creds = await enroll(server, 'p1')
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')
    node.send({ type: 'hello', firmware: '1.0.0', location_mode: 'fixed', location: { lat: 10, lon: 20 } })
    await new Promise(r => setTimeout(r, 150))
    const get = async () => (await api(server, 'GET', '/api/printers')).json.printers[0].location
    expect(await get()).toMatchObject({ lat: 10, lon: 20, source: 'node' })

    node.send({ type: 'wifi.scan', aps: [{ bssid: 'a4:2b:b0:11:22:33', rssi: -48 }, { bssid: '3c:84:6a:44:55:66', rssi: -71 }] })
    await new Promise(r => setTimeout(r, 150))
    expect(await get()).toMatchObject({ lat: 10, source: 'node' })

    await api(server, 'PUT', `/api/printers/${creds.node_id}/location`, { lat: 1, lon: 2 }, ADMIN)
    node.send({ type: 'hello', firmware: '1.0.0', location_mode: 'fixed', location: { lat: 10, lon: 20 } })
    await new Promise(r => setTimeout(r, 150))
    expect(await get()).toMatchObject({ lat: 1, lon: 2, source: 'manual' })

    await api(server, 'DELETE', `/api/printers/${creds.node_id}/location`, undefined, ADMIN)
    node.send({ type: 'hello', firmware: '1.0.0', location_mode: 'off' })
    await new Promise(r => setTimeout(r, 150))
    expect(await get()).toBeNull()
    node.close()
  })

  it('drops a node-side position when the node goes back to auto', async () => {
    const creds = await enroll(server, 'p1')
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')
    node.send({ type: 'hello', firmware: '1.0.0', location_mode: 'fixed', location: { lat: 10, lon: 20 } })
    node.send({ type: 'hello', firmware: '1.0.0', location_mode: 'auto' })
    await new Promise(r => setTimeout(r, 200))
    expect((await api(server, 'GET', '/api/printers')).json.printers[0].location).toBeNull()
    node.close()
  })
})

describe('remote firmware updates', () => {
  let webRoot: string
  const image = Buffer.from('firmware-image-bytes')

  beforeEach(async () => {
    webRoot = await mkdtemp(path.join(tmpdir(), 'stikka-fw-'))
    await mkdir(path.join(webRoot, 'firmware', 'board-a'), { recursive: true })
    await writeFile(path.join(webRoot, 'firmware', 'index.json'), JSON.stringify({ default: 'board-a', environments: [{ env: 'board-a' }, { env: 'ghost' }, { env: '../evil' }] }))
    await writeFile(path.join(webRoot, 'firmware', 'board-a', 'manifest.json'), JSON.stringify({ version: '1.2.0+abc1234' }))
    await writeFile(path.join(webRoot, 'firmware', 'board-a', 'firmware.bin'), image)
    server.config.WEB_ROOT = webRoot
  })

  it('lists the catalog for the admin only, skipping incomplete or unsafe entries', async () => {
    expect((await api(server, 'GET', '/api/admin/firmware')).status).toBe(401)
    const { json } = await api(server, 'GET', '/api/admin/firmware', undefined, ADMIN)
    expect(json.firmware).toEqual([
      {
        env: 'board-a',
        version: '1.2.0+abc1234',
        size: image.length,
        sha256: createHash('sha256').update(image).digest('hex'),
        url: `${server.base}/firmware/board-a/firmware.bin`,
        is_default: true,
      },
    ])
  })

  it('pushes the image for the node\'s environment and tracks the update to completion', async () => {
    const creds = await enroll(server, 'p1')
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')
    node.send({ type: 'hello', firmware: '1.0.0', firmware_env: 'board-a' })
    await new Promise(r => setTimeout(r, 150))

    expect((await api(server, 'POST', `/api/printers/${creds.node_id}/firmware`, {})).status).toBe(401)
    const res = await api(server, 'POST', `/api/printers/${creds.node_id}/firmware`, {}, ADMIN)
    expect(res.status).toBe(202)
    expect(res.json.update).toMatchObject({ target: '1.2.0+abc1234', status: 'requested' })

    const offer = await node.next(m => m.type === 'firmware.update')
    expect(offer).toMatchObject({
      version: '1.2.0+abc1234',
      url: `${server.base}/firmware/board-a/firmware.bin`,
      sha256: createHash('sha256').update(image).digest('hex'),
      size: image.length,
    })

    // Another request while one is running is refused.
    expect((await api(server, 'POST', `/api/printers/${creds.node_id}/firmware`, {}, ADMIN)).status).toBe(409)

    node.send({ type: 'firmware.update.status', version: '1.2.0+abc1234', status: 'downloading' })
    await new Promise(r => setTimeout(r, 150))
    expect((await api(server, 'GET', '/api/printers')).json.printers[0].update.status).toBe('downloading')

    // The node reboots and says hello with the new version.
    node.send({ type: 'hello', firmware: '1.2.0+abc1234', firmware_env: 'board-a' })
    await new Promise(r => setTimeout(r, 150))
    expect((await api(server, 'GET', '/api/printers')).json.printers[0]).toMatchObject({
      firmware: '1.2.0+abc1234',
      update: { target: '1.2.0+abc1234', status: 'done' },
    })
    node.close()
  })

  it('records a failure the node reports', async () => {
    const creds = await enroll(server, 'p1')
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')
    node.send({ type: 'hello', firmware: '1.0.0', firmware_env: 'board-a' })
    await new Promise(r => setTimeout(r, 150))
    expect((await api(server, 'POST', `/api/printers/${creds.node_id}/firmware`, {}, ADMIN)).status).toBe(202)
    await node.next(m => m.type === 'firmware.update')
    node.send({ type: 'firmware.update.status', status: 'failed', message: 'checksum mismatch' })
    await new Promise(r => setTimeout(r, 150))
    expect((await api(server, 'GET', '/api/printers')).json.printers[0].update).toMatchObject({ status: 'failed', message: 'checksum mismatch' })
    node.close()
  })

  it('needs an environment for nodes that do not report one, and an online node', async () => {
    const creds = await enroll(server, 'p1')
    expect((await api(server, 'POST', `/api/printers/${creds.node_id}/firmware`, {}, ADMIN)).status).toBe(409)
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')
    node.send({ type: 'hello', firmware: '0.9.0' })
    await new Promise(r => setTimeout(r, 150))
    expect((await api(server, 'POST', `/api/printers/${creds.node_id}/firmware`, {}, ADMIN)).status).toBe(400)
    expect((await api(server, 'POST', `/api/printers/${creds.node_id}/firmware`, { env: 'nope' }, ADMIN)).status).toBe(404)
    expect((await api(server, 'POST', `/api/printers/${creds.node_id}/firmware`, { env: 'board-a' }, ADMIN)).status).toBe(202)
    node.close()
  })
})

describe('revoking', () => {
  it('disconnects the node and invalidates its secret', async () => {
    const creds = await enroll(server, 'p1')
    const node = await connectNode(server, creds)
    await node.next(m => m.type === 'welcome')
    expect((await api(server, 'DELETE', `/api/printers/${creds.node_id}`, undefined, ADMIN)).status).toBe(204)
    expect(await node.closed).toBe(4001)
    await expect(connectNode(server, creds)).rejects.toThrow('HTTP 401')
    expect((await api(server, 'GET', '/api/printers')).json.printers).toEqual([])
  })
})

describe('fonts', () => {
  it('stores an uploaded font and serves it', async () => {
    const form = new FormData()
    form.append('name', 'Comic Neue')
    form.append('file', new Blob([Buffer.from('fake-font-bytes')]), 'ComicNeue.ttf')
    const res = await fetch(`${server.base}/api/fonts`, { method: 'POST', body: form })
    expect(res.status).toBe(201)
    const { fonts } = (await api(server, 'GET', '/api/fonts')).json
    expect(fonts).toHaveLength(1)
    expect(fonts[0].name).toBe('Comic Neue')
    expect(await (await fetch(server.base + fonts[0].url)).text()).toBe('fake-font-bytes')
  })

  it('rejects non-font files', async () => {
    const form = new FormData()
    form.append('file', new Blob(['x']), 'evil.html')
    expect((await fetch(`${server.base}/api/fonts`, { method: 'POST', body: form })).status).toBe(400)
  })
})

describe('stats', () => {
  it('counts recorded prints by kind', async () => {
    expect((await api(server, 'POST', '/api/stats/record', { kind: 'cat' })).status).toBe(204)
    expect((await api(server, 'POST', '/api/stats/record', { kind: 'none' })).status).toBe(204)
    expect((await api(server, 'POST', '/api/stats/record', { kind: 'printed_total = 0;--' })).status).toBe(400)
    expect((await api(server, 'POST', '/api/stats/record', { kind: 'constructor' })).status).toBe(400)
    // No node_id: counted in the global bucket.
    const stats = (await api(server, 'GET', '/api/stats')).json
    expect(stats.unassigned).toMatchObject({ printed_total: 2, printed_cats: 1, printed_without_image: 1, printed_dogs: 0 })
    expect(stats.total.printed_total).toBe(2)
    expect(stats.printers).toEqual({})
  })

  it('counts prints per printer, and nametags instead of dinos', async () => {
    const a = await enroll(server, 'alpha', 'chip-a')
    const b = await enroll(server, 'beta', 'chip-b')
    await api(server, 'POST', '/api/stats/record', { kind: 'nametag', node_id: a.node_id })
    await api(server, 'POST', '/api/stats/record', { kind: 'nametag', node_id: a.node_id })
    await api(server, 'POST', '/api/stats/record', { kind: 'cat', node_id: b.node_id })
    await api(server, 'POST', '/api/stats/record', { kind: 'cat' })
    expect((await api(server, 'POST', '/api/stats/record', { kind: 'cat', node_id: 'nope' })).status).toBe(404)
    expect((await api(server, 'POST', '/api/stats/record', { kind: 'dino' })).status).toBe(400)

    const stats = (await api(server, 'GET', '/api/stats')).json
    expect(stats.printers[a.node_id]).toMatchObject({ printed_total: 2, printed_nametags: 2, printed_cats: 0 })
    expect(stats.printers[b.node_id]).toMatchObject({ printed_total: 1, printed_cats: 1, printed_nametags: 0 })
    expect(stats.unassigned).toMatchObject({ printed_total: 1, printed_cats: 1 })
    expect(stats.total).toMatchObject({ printed_total: 4, printed_cats: 2, printed_nametags: 2 })
    expect(stats.total).not.toHaveProperty('printed_dinos')
  })

  it('drops a printer\'s counters when the printer is deleted', async () => {
    const a = await enroll(server, 'alpha', 'chip-a')
    await api(server, 'POST', '/api/stats/record', { kind: 'cat', node_id: a.node_id })
    await api(server, 'DELETE', `/api/printers/${a.node_id}`, undefined, ADMIN)
    const stats = (await api(server, 'GET', '/api/stats')).json
    expect(stats.printers).toEqual({})
    expect(stats.total.printed_total).toBe(0)
  })
})

describe('admin settings', () => {
  const settings = { hidden_tabs: ['fonts'], hidden_themes: ['ice'], default_theme: 'green' }

  it('checks the admin password', async () => {
    expect((await api(server, 'GET', '/api/admin/check')).status).toBe(401)
    expect((await api(server, 'GET', '/api/admin/check', undefined, 'wrong-password-0123456789')).status).toBe(401)
    expect((await api(server, 'GET', '/api/admin/check', undefined, ADMIN)).status).toBe(204)
  })

  it('changes the admin password, which replaces ADMIN_TOKEN', async () => {
    const next = 'a-brand-new-password-123'
    expect((await api(server, 'PUT', '/api/admin/password', { new_password: next })).status).toBe(401)
    expect((await api(server, 'PUT', '/api/admin/password', { new_password: 'short' }, ADMIN)).status).toBe(400)
    expect((await api(server, 'PUT', '/api/admin/password', { new_password: next }, ADMIN)).status).toBe(204)
    expect((await api(server, 'GET', '/api/admin/check', undefined, ADMIN)).status).toBe(401)
    expect((await api(server, 'GET', '/api/admin/check', undefined, next)).status).toBe(204)
    // Back to the original so the other tests keep working.
    expect((await api(server, 'PUT', '/api/admin/password', { new_password: ADMIN }, next)).status).toBe(204)
    expect((await api(server, 'GET', '/api/admin/check', undefined, ADMIN)).status).toBe(204)
  })

  it('stores hidden tabs and themes and serves them in /config.json', async () => {
    expect((await api(server, 'PUT', '/api/settings', settings)).status).toBe(401)
    expect((await api(server, 'PUT', '/api/settings', settings, ADMIN)).status).toBe(200)
    const app = (await api(server, 'GET', '/config.json')).json.app
    expect(app).toMatchObject({ hiddenTabs: ['fonts'], hiddenThemes: ['ice'], defaultTheme: 'green' })
  })

  it('lets the admin set the title and subtitle, and falls back when cleared', async () => {
    const base = { hidden_tabs: [], hidden_themes: [], default_theme: null }
    expect((await api(server, 'PUT', '/api/settings', { ...base, title: 'Party Labels', subtitle: 'Stick it' }, ADMIN)).status).toBe(200)
    expect((await api(server, 'GET', '/config.json')).json.app).toMatchObject({ name: 'Party Labels', subtitle: 'Stick it' })
    // Leaving them out keeps them.
    await api(server, 'PUT', '/api/settings', base, ADMIN)
    expect((await api(server, 'GET', '/config.json')).json.app.name).toBe('Party Labels')
    expect((await api(server, 'PUT', '/api/settings', { ...base, title: '   ' }, ADMIN)).status).toBe(400)
    await api(server, 'PUT', '/api/settings', { ...base, title: null, subtitle: null }, ADMIN)
    expect((await api(server, 'GET', '/config.json')).json.app.name).not.toBe('Party Labels')
  })

  it('stores per-theme colours, keeps them when omitted, and validates the shape', async () => {
    const base = { hidden_tabs: [], hidden_themes: [], default_theme: null }
    const colors = { mallory: { title: 'additional-04' } }
    expect((await api(server, 'PUT', '/api/settings', { ...base, theme_colors: colors }, ADMIN)).status).toBe(200)
    expect((await api(server, 'GET', '/config.json')).json.app.themeColors).toEqual(colors)
    await api(server, 'PUT', '/api/settings', base, ADMIN)
    expect((await api(server, 'GET', '/config.json')).json.app.themeColors).toEqual(colors)
    expect((await api(server, 'PUT', '/api/settings', { ...base, theme_colors: { 'Bad Name': {} } }, ADMIN)).status).toBe(400)
    await api(server, 'PUT', '/api/settings', { ...base, theme_colors: {} }, ADMIN)
    expect((await api(server, 'GET', '/config.json')).json.app.themeColors).toEqual({})
  })

  it('lets the admin set the default ZPL template, and falls back when cleared', async () => {
    const base = { hidden_tabs: [], hidden_themes: [], default_theme: null }
    expect((await api(server, 'PUT', '/api/settings', { ...base, zpl_example: '^XA^XZ' }, ADMIN)).status).toBe(200)
    expect((await api(server, 'GET', '/config.json')).json.app.zplExample).toBe('^XA^XZ')
    // Leaving it out keeps it.
    await api(server, 'PUT', '/api/settings', base, ADMIN)
    expect((await api(server, 'GET', '/config.json')).json.app.zplExample).toBe('^XA^XZ')
    // Null or blank resets.
    await api(server, 'PUT', '/api/settings', { ...base, zpl_example: '  ' }, ADMIN)
    expect((await api(server, 'GET', '/config.json')).json.app.zplExample).toBeUndefined()
  })

  it('stores a ZPL template per printer, admin only, and clears it when blank', async () => {
    const creds = await enroll(server, 'p1')
    const path = `/api/printers/${creds.node_id}/zpl-template`
    const zpl = '^XA^FD$Name$^FS^XZ'
    expect((await api(server, 'PUT', path, { template: zpl })).status).toBe(401)
    const res = await api(server, 'PUT', path, { template: zpl }, ADMIN)
    expect(res.status).toBe(200)
    expect(res.json.zpl_template).toBe(zpl)
    expect((await api(server, 'GET', '/api/printers')).json.printers[0].zpl_template).toBe(zpl)
    await api(server, 'PUT', path, { template: ' ' }, ADMIN)
    expect((await api(server, 'GET', '/api/printers')).json.printers[0].zpl_template).toBeNull()
    expect((await api(server, 'PUT', '/api/printers/nope/zpl-template', { template: zpl }, ADMIN)).status).toBe(404)
  })

  it('rejects hiding the label or settings tab, or hiding the default theme', async () => {
    expect((await api(server, 'PUT', '/api/settings', { ...settings, hidden_tabs: ['settings'] }, ADMIN)).status).toBe(400)
    expect((await api(server, 'PUT', '/api/settings', { ...settings, hidden_tabs: ['label'] }, ADMIN)).status).toBe(400)
    expect((await api(server, 'PUT', '/api/settings', { ...settings, default_theme: 'ice' }, ADMIN)).status).toBe(400)
    expect((await api(server, 'PUT', '/api/settings', { ...settings, hidden_tabs: ['Bad Name!'] }, ADMIN)).status).toBe(400)
  })

  it('resets the stats only for the admin', async () => {
    const a = await enroll(server, 'alpha', 'chip-a')
    await api(server, 'POST', '/api/stats/record', { kind: 'cat' })
    await api(server, 'POST', '/api/stats/record', { kind: 'cat', node_id: a.node_id })
    expect((await api(server, 'DELETE', '/api/stats')).status).toBe(401)
    expect((await api(server, 'DELETE', '/api/stats', undefined, ADMIN)).status).toBe(204)
    const stats = (await api(server, 'GET', '/api/stats')).json
    expect(stats.total).toMatchObject({ printed_total: 0, printed_cats: 0 })
  })
})

describe('web app config', () => {
  it('serves /config.json in server mode', async () => {
    const res = await api(server, 'GET', '/config.json')
    expect(res.status).toBe(200)
    expect(res.json.mode).toBe('server')
  })
})

describe('decodePayload', () => {
  it('decodes every encoding the frontend uses', () => {
    expect(decodePayload('utf8', '^XA').toString()).toBe('^XA')
    expect(decodePayload('base64_utf8', Buffer.from('^XA').toString('base64')).toString()).toBe('^XA')
    expect(decodePayload('base64_bytes', 'AQID')).toEqual(Buffer.from([1, 2, 3]))
    expect(decodePayload('data_url', 'data:image/png;base64,AQID')).toEqual(Buffer.from([1, 2, 3]))
    expect(() => decodePayload('data_url', 'AQID')).toThrow()
  })
})
