import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import 'leaflet.markercluster'
import 'leaflet.markercluster/dist/MarkerCluster.css'
import 'leaflet.markercluster/dist/MarkerCluster.Default.css'
import { el } from './dom-helpers'
import { getServerPrinterEntries } from './server-client'

// Map of every printer that has coordinates (from Wi-Fi geolocation or a pin
// set by hand). Markers are inline-SVG pins (a printer symbol, coloured by
// printer type) rather than Leaflet's default image icon, which bundlers can't
// resolve.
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

  // Pin colour per printer type; offline printers are greyed out and a low or
  // empty roll shows as a coloured dot on the pin.
  function typeColor(type: string): string {
    switch (type) {
      case 'brother_ql': case 'ql': return '#3b82c4'
      case 'seiko_slp': case 'seiko': return '#9a5fc7'
      case 'zpl': case 'zebra': return '#e08a1e'
      default: return '#5a6b5a'
    }
  }

  function printerIcon(type: string, online: boolean, roll: string): L.DivIcon {
    const fill = online ? typeColor(type) : '#888888'
    const dot = online && roll !== 'ok'
      ? `<circle cx="27" cy="9" r="5" fill="${roll === 'empty' ? '#ea6f82' : '#f88a30'}" stroke="#001300" stroke-width="1.5"/>`
      : ''
    const html = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="42" viewBox="0 0 32 42">
      <path d="M16 41C16 41 2 26 2 16a14 14 0 0 1 28 0c0 10-14 25-14 25z" fill="${fill}" stroke="#001300" stroke-width="2"/>
      <g fill="#fff" stroke="#001300" stroke-width="1.2" stroke-linejoin="round">
        <rect x="11" y="6.5" width="10" height="5" rx="0.6"/>
        <rect x="8" y="11.5" width="16" height="8" rx="1.5" fill="#f2f2f2"/>
        <rect x="11" y="16.5" width="10" height="7" rx="0.6"/>
      </g>${dot}</svg>`
    return L.divIcon({ html, className: online ? 'printer-pin' : 'printer-pin printer-pin-offline', iconSize: [32, 42], iconAnchor: [16, 41], popupAnchor: [0, -36], tooltipAnchor: [14, -22] })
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
      L.marker([lat, lon], { icon: printerIcon(e.printer.type, e.online, e.roll) })
        .bindPopup(popup).bindTooltip(e.printer.name).addTo(layer!)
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
