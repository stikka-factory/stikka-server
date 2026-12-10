import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LogBuffer } from '../src/log-buffer.js'
import { ADMIN, api, startServer, type TestServer } from './helpers.js'

const line = (rec: Record<string, unknown>): string => JSON.stringify({ level: 30, time: 1, ...rec }) + '\n'

describe('LogBuffer', () => {
  it('parses pino lines, keeps the printer name and appends error messages', () => {
    const logs = new LogBuffer()
    logs.write(line({ msg: '[lab] connected', printer: 'lab', nodeId: 'n1' }) + line({ level: 50, msg: 'save failed', err: { message: 'boom' } }))
    logs.write('not json\n' + line({ level: 20, msg: 'debug' }))
    const { entries, last } = logs.since()
    expect(last).toBe(2)
    expect(entries).toEqual([
      { seq: 1, time: 1, level: 'info', msg: '[lab] connected', printer: 'lab' },
      { seq: 2, time: 1, level: 'error', msg: 'save failed: boom' },
    ])
  })

  it('drops the oldest lines past its capacity and returns only newer ones', () => {
    const logs = new LogBuffer(3)
    for (let i = 1; i <= 5; i++) logs.write(line({ msg: `m${i}` }))
    expect(logs.since().entries.map(e => e.msg)).toEqual(['m3', 'm4', 'm5'])
    expect(logs.since(4).entries.map(e => e.msg)).toEqual(['m5'])
    expect(logs.since(5)).toEqual({ entries: [], last: 5 })
  })
})

describe('GET /api/admin/logs', () => {
  let server: TestServer

  beforeAll(async () => {
    server = await startServer()
  })
  afterAll(async () => {
    await server.app.close()
  })

  it('needs the admin password', async () => {
    expect((await api(server, 'GET', '/api/admin/logs')).status).toBe(401)
  })

  it('returns the buffered lines after a given seq', async () => {
    server.logs.write(line({ msg: '[a] one', printer: 'a' }) + line({ level: 40, msg: '[b] two', printer: 'b' }))
    const all = await api(server, 'GET', '/api/admin/logs', undefined, ADMIN)
    expect(all.status).toBe(200)
    expect(all.json.entries.map((e: { msg: string }) => e.msg)).toEqual(['[a] one', '[b] two'])
    const newer = await api(server, 'GET', `/api/admin/logs?after=${all.json.entries[0].seq}`, undefined, ADMIN)
    expect(newer.json).toEqual({ entries: [{ seq: all.json.last, time: 1, level: 'warn', msg: '[b] two', printer: 'b' }], last: all.json.last })
  })
})
