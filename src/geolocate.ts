import type { AccessPoint } from './protocol.js'

export interface GeoFix {
  lat: number
  lon: number
  accuracy_m: number
}

export type Geolocator = (aps: AccessPoint[]) => Promise<GeoFix | null>

// beaconDB and Google both speak the request/response format Mozilla
// Location Service introduced, so one implementation covers both.
const ENDPOINTS = {
  beacondb: 'https://api.beacondb.net/v1/geolocate',
  google: 'https://www.googleapis.com/geolocation/v1/geolocate',
} as const

export function createGeolocator(
  provider: 'none' | 'beacondb' | 'google',
  apiKey?: string,
  fetchImpl: typeof fetch = fetch,
): Geolocator {
  if (provider === 'none') return async () => null

  const url = provider === 'google' ? `${ENDPOINTS.google}?key=${encodeURIComponent(apiKey ?? '')}` : ENDPOINTS.beacondb

  return async aps => {
    // A fix needs at least two access points; one BSSID alone is refused by
    // both providers (and would pin a single router's location anyway).
    if (aps.length < 2) return null
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'stikka-server (github.com/stikka-factory/stikka-server)' },
      body: JSON.stringify({
        considerIp: false,
        wifiAccessPoints: aps.map(ap => ({
          macAddress: ap.bssid.toLowerCase(),
          signalStrength: ap.rssi,
          ...(ap.channel !== undefined ? { channel: ap.channel } : {}),
        })),
      }),
      signal: AbortSignal.timeout(10_000),
    })
    // 404 means "no fix for these networks", not an error.
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`Geolocation provider returned HTTP ${res.status}`)
    const body = (await res.json()) as { location?: { lat?: number; lng?: number }; accuracy?: number }
    const { lat, lng } = body.location ?? {}
    if (typeof lat !== 'number' || typeof lng !== 'number') return null
    return { lat, lon: lng, accuracy_m: body.accuracy ?? 0 }
  }
}
