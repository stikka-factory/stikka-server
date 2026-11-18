import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { el } from './dom-helpers'
import { getServerPrinterEntries } from './server-client'

// Map of every printer that has coordinates (from Wi-Fi geolocation or a pin
// set by hand). Markers are circle markers rather than Leaflet's default
// image icon, which bundlers can't resolve.
export function buildMapTab(): { root: HTMLElement; refresh: () => void; show: () => void; hasMarkers: () => boolean } {
  const mapEl = el('div', { class: 'map-view' })
  const root = el('div', { class: 'tab-content' }, mapEl)

  let map: L.Map | null = null
  let layer: L.LayerGroup | null = null
  let markerCount = 0
  let fitted = false

  function ensureMap(): L.Map {
    if (map) return map
    map = L.map(mapEl, { worldCopyJump: true }).setView([20, 0], 2)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map)
    layer = L.layerGroup().addTo(map)
    return map
  }

  function colorOf(online: boolean, roll: string): string {
    if (!online) return '#888888'
    if (roll === 'empty') return '#ea6f82'
    if (roll === 'low') return '#f88a30'
    return '#75b44b'
  }

  function refresh(): void {
    const located = getServerPrinterEntries().filter(e => e.coords)
    const hadMarkers = markerCount > 0
    markerCount = located.length
    if (!map && !located.length) return
    const m = ensureMap()
    layer!.clearLayers()
    const points: L.LatLngTuple[] = []
    for (const e of located) {
      const { lat, lon } = e.coords!
      points.push([lat, lon])
      const popup = el('div', {},
        el('strong', {}, e.printer.name),
        el('br'),
        e.online ? (e.busy ? 'Printing' : 'Online') : 'Offline',
        e.online && e.roll !== 'ok' ? ` · roll ${e.roll}` : '',
        el('br'),
        `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
      )
      L.circleMarker([lat, lon], {
        radius: 9, weight: 2, color: '#001300', fillColor: colorOf(e.online, e.roll), fillOpacity: 0.9,
      }).bindPopup(popup).bindTooltip(e.printer.name).addTo(layer!)
    }
    if (points.length && (!fitted || !hadMarkers)) {
      m.fitBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: 15 })
      fitted = true
    }
  }

  // Leaflet measures its container, which is 0x0 while the tab is hidden.
  function show(): void {
    requestAnimationFrame(() => map?.invalidateSize())
  }

  return { root, refresh, show, hasMarkers: () => markerCount > 0 }
}
