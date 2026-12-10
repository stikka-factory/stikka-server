import { describe, expect, it } from 'vitest'
import { loadConfig } from '../src/config.js'
import { createBeaconDbSubmitter, createGeolocator } from '../src/geolocate.js'

const aps = [
  { bssid: 'A4:2B:B0:11:22:33', rssi: -48, channel: 6 },
  { bssid: '3c:84:6a:44:55:66', rssi: -71 },
]

type Reply = { status: number; body?: unknown } | Error

function fakeFetch(replies: Record<string, Reply>) {
  const calls: { url: string; body: any }[] = []
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) })
    const key = Object.keys(replies).find(k => url.includes(k))
    const reply = key ? replies[key]! : { status: 500 }
    if (reply instanceof Error) throw reply
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  }) as unknown as typeof fetch
  return { impl, calls }
}

const fix = (lat: number) => ({ status: 200, body: { location: { lat, lng: 8.5 }, accuracy: 25 } })

describe('geolocator chain', () => {
  it('uses the first provider that has a location', async () => {
    const f = fakeFetch({ beacondb: fix(47), googleapis: fix(48) })
    const locate = createGeolocator(['beacondb', 'google'], 'k', f.impl)
    expect(await locate(aps)).toEqual({ lat: 47, lon: 8.5, accuracy_m: 25, provider: 'beacondb' })
    expect(f.calls).toHaveLength(1)
  })

  it('falls back to Google when beaconDB has no location', async () => {
    const f = fakeFetch({ beacondb: { status: 404 }, googleapis: fix(48) })
    const locate = createGeolocator(['beacondb', 'google'], 'k', f.impl)
    expect(await locate(aps)).toMatchObject({ lat: 48, provider: 'google' })
    expect(f.calls[1]!.url).toContain('key=k')
    expect(f.calls[1]!.body.wifiAccessPoints[0]).toEqual({ macAddress: 'a4:2b:b0:11:22:33', signalStrength: -48, channel: 6 })
  })

  it('falls back when beaconDB fails, and throws only when every provider fails', async () => {
    const ok = fakeFetch({ beacondb: new Error('down'), googleapis: fix(48) })
    expect(await createGeolocator(['beacondb', 'google'], 'k', ok.impl)(aps)).toMatchObject({ provider: 'google' })
    const bad = fakeFetch({ beacondb: { status: 503 }, googleapis: { status: 403 } })
    await expect(createGeolocator(['beacondb', 'google'], 'k', bad.impl)(aps)).rejects.toThrow('google returned HTTP 403')
  })

  it('returns null when nobody knows the networks, or with fewer than two of them', async () => {
    const f = fakeFetch({ beacondb: { status: 404 }, googleapis: { status: 404 } })
    expect(await createGeolocator(['beacondb', 'google'], 'k', f.impl)(aps)).toBeNull()
    expect(await createGeolocator(['beacondb'], undefined, f.impl)(aps.slice(0, 1))).toBeNull()
    expect(await createGeolocator([], undefined, f.impl)(aps)).toBeNull()
  })
})

describe('beaconDB submitter', () => {
  it('posts a geosubmit v2 item with the position and access points', async () => {
    const f = fakeFetch({ geosubmit: { status: 200, body: {} } })
    await createBeaconDbSubmitter(f.impl)(aps, { lat: 46.5, lon: 7.25 })
    expect(f.calls[0]!.url).toBe('https://api.beacondb.net/v2/geosubmit')
    const item = f.calls[0]!.body.items[0]
    expect(item.position).toEqual({ latitude: 46.5, longitude: 7.25, source: 'manual' })
    expect(item.wifiAccessPoints).toHaveLength(2)
    expect(typeof item.timestamp).toBe('number')
  })

  it('throws on an error reply', async () => {
    const f = fakeFetch({ geosubmit: { status: 400 } })
    await expect(createBeaconDbSubmitter(f.impl)(aps, { lat: 1, lon: 2 })).rejects.toThrow('HTTP 400')
  })
})

describe('GEO_PROVIDER', () => {
  const base = { DATABASE_URL: 'postgres://x', ADMIN_TOKEN: 'x'.repeat(16) }
  it('accepts a list and drops none', () => {
    expect(loadConfig({ ...base, GEO_PROVIDER: 'beacondb, google', GEO_API_KEY: 'k' }).GEO_PROVIDER).toEqual(['beacondb', 'google'])
    expect(loadConfig({ ...base, GEO_PROVIDER: 'none' }).GEO_PROVIDER).toEqual([])
    expect(loadConfig(base).GEO_PROVIDER).toEqual([])
  })
  it('needs a key for google and rejects unknown providers', () => {
    expect(() => loadConfig({ ...base, GEO_PROVIDER: 'beacondb,google' })).toThrow('GEO_API_KEY')
    expect(() => loadConfig({ ...base, GEO_PROVIDER: 'wigle' })).toThrow()
  })
})
