import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import 'leaflet.markercluster'
import 'leaflet.markercluster/dist/MarkerCluster.css'
import 'leaflet.markercluster/dist/MarkerCluster.Default.css'
import { el } from './dom-helpers'
import { getServerPrinterEntries } from './server-client'

// Map of every printer that has coordinates (from Wi-Fi geolocation or a pin
// set by hand). Markers are circle markers rather than Leaflet's default
// image icon, which bundlers can't resolve.
export function buildMapTab(): { root: HTMLElement; refresh: () => void; show: () => void; hasMarkers: () => boolean } {
  const mapEl = el('div', { class: 'map-view' })
  const root = el('div', { class: 'tab-content' }, mapEl)

  let map: L.Map | null = null
  let layer: L.MarkerClusterGroup | null = null
  let markerCount = 0
  let fitted = false
  let userMoved = false

  function ensureMap(): L.Map {
    if (map) return map
    map = L.map(mapEl, { worldCopyJump: true }).setView([20, 0], 2)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map)
    layer = L.markerClusterGroup({ maxClusterRadius: 40 }).addTo(map)
    map.on('dragstart', () => { userMoved = true })
    return map
  }

  function colorOf(online: boolean, roll: string): string {
    if (!online) return '#888888'
    if (roll === 'empty') return '#ea6f82'
    if (roll === 'low') return '#f88a30'
    return '#75b44b'
  }

  function fitAll(): void {
    if (!map || !markerCount) return
    map.invalidateSize()
    map.fitBounds(layer!.getBounds(), { padding: [50, 50], maxZoom: 15 })
    fitted = true
  }

  function refresh(): void {
    const located = getServerPrinterEntries().filter(e => e.coords)
    const hadMarkers = markerCount > 0
    markerCount = located.length
    if (!map && !located.length) return
    ensureMap()
    layer!.clearLayers()
    for (const e of located) {
      const { lat, lon } = e.coords!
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
    if (located.length && (!fitted || !hadMarkers)) fitAll()
  }

  // Leaflet measures its container, which is 0x0 while the tab is hidden, so
  // an earlier fit was computed against the wrong size: refit once visible.
  function show(): void {
    requestAnimationFrame(() => {
      if (!map) return
      if (!userMoved) fitAll()
      else map.invalidateSize()
    })
  }

  return { root, refresh, show, hasMarkers: () => markerCount > 0 }
}
