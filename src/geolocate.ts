import type { GeoProviderName } from './config.js'
import type { AccessPoint } from './protocol.js'

export interface GeoFix {
  lat: number
  lon: number
  accuracy_m: number
  // Which provider found it, when known.
  provider?: string
}

export type Geolocator = (aps: AccessPoint[]) => Promise<GeoFix | null>

// beaconDB and Google both speak the request/response format Mozilla
// Location Service introduced, so one implementation covers both.
const ENDPOINTS = {
  beacondb: 'https://api.beacondb.net/v1/geolocate',
  google: 'https://www.googleapis.com/geolocation/v1/geolocate',
} as const

const USER_AGENT = 'stikka-server (github.com/stikka-factory/stikka-server)'

function wifiAccessPoints(aps: AccessPoint[]) {
  return aps.map(ap => ({
    macAddress: ap.bssid.toLowerCase(),
    signalStrength: ap.rssi,
    ...(ap.channel !== undefined ? { channel: ap.channel } : {}),
  }))
}

function createProvider(provider: GeoProviderName, apiKey: string | undefined, fetchImpl: typeof fetch): Geolocator {
  const url = provider === 'google' ? `${ENDPOINTS.google}?key=${encodeURIComponent(apiKey ?? '')}` : ENDPOINTS.beacondb

  return async aps => {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': USER_AGENT },
      body: JSON.stringify({ considerIp: false, wifiAccessPoints: wifiAccessPoints(aps) }),
      signal: AbortSignal.timeout(10_000),
    })
    // 404 means "no fix for these networks", not an error.
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`${provider} returned HTTP ${res.status}`)
    const body = (await res.json()) as { location?: { lat?: number; lng?: number }; accuracy?: number }
    const { lat, lng } = body.location ?? {}
    if (typeof lat !== 'number' || typeof lng !== 'number') return null
    return { lat, lon: lng, accuracy_m: body.accuracy ?? 0, provider }
  }
}

// Tries the providers in order and returns the first fix. Throws only when
// every provider failed with an error; "no fix" from all of them is null.
export function createGeolocator(
  providers: GeoProviderName[],
  apiKey?: string,
  fetchImpl: typeof fetch = fetch,
): Geolocator {
  const chain = providers.map(p => createProvider(p, apiKey, fetchImpl))

  return async aps => {
    // A fix needs at least two access points; one BSSID alone is refused by
    // both providers (and would pin a single router's location anyway).
    if (aps.length < 2 || chain.length === 0) return null
    const errors: unknown[] = []
    for (const locate of chain) {
      try {
        const fix = await locate(aps)
        if (fix) return fix
      } catch (err) {
        errors.push(err)
      }
    }
    if (errors.length === chain.length) throw errors[errors.length - 1]
    return null
  }
}

// Contributes one observation to beaconDB: the access points a printer saw,
// at a location set by hand. Same format as Mozilla's geosubmit v2.
export type GeoSubmitter = (aps: AccessPoint[], position: { lat: number; lon: number }) => Promise<void>

export function createBeaconDbSubmitter(fetchImpl: typeof fetch = fetch): GeoSubmitter {
  return async (aps, position) => {
    const res = await fetchImpl('https://api.beacondb.net/v2/geosubmit', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': USER_AGENT },
      body: JSON.stringify({
        items: [
          {
            timestamp: Date.now(),
            position: { latitude: position.lat, longitude: position.lon, source: 'manual' },
            wifiAccessPoints: wifiAccessPoints(aps),
          },
        ],
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) throw new Error(`beaconDB geosubmit returned HTTP ${res.status}`)
  }
}
