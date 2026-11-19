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
  let userMoved = false

  function ensureMap(): L.Map {
    if (map) return map
    map = L.map(mapEl, { worldCopyJump: true }).setView([20, 0], 2)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map)
    layer = L.layerGroup().addTo(map)
    map.on('dragstart', () => { userMoved = true })
    return map
  }

  function colorOf(online: boolean, roll: string): string {
    if (!online) return '#888888'
    if (roll === 'empty') return '#ea6f82'
    if (roll === 'low') return '#f88a30'
    return '#75b44b'
  }

  type Entry = ReturnType<typeof getServerPrinterEntries>[number]
  let located: Entry[] = []

  // Greedy pixel-distance grouping: printers closer than GROUP_PX on screen
  // collapse into one numbered marker, re-evaluated on every zoom.
  const GROUP_PX = 36

  function render(): void {
    if (!map || !layer) return
    layer.clearLayers()
    const groups: { entries: Entry[]; x: number; y: number }[] = []
    for (const e of located) {
      const p = map.latLngToLayerPoint([e.coords!.lat, e.coords!.lon])
      const g = groups.find(g => Math.hypot(g.x - p.x, g.y - p.y) < GROUP_PX)
      if (g) {
        g.entries.push(e)
        g.x = (g.x * (g.entries.length - 1) + p.x) / g.entries.length
        g.y = (g.y * (g.entries.length - 1) + p.y) / g.entries.length
      } else groups.push({ entries: [e], x: p.x, y: p.y })
    }
    for (const g of groups) {
      const ll = g.entries.length === 1
        ? L.latLng(g.entries[0].coords!.lat, g.entries[0].coords!.lon)
        : map.layerPointToLatLng(L.point(g.x, g.y))
      if (g.entries.length === 1) {
        const e = g.entries[0]
        const { lat, lon } = e.coords!
        const popup = el('div', {},
          el('strong', {}, e.printer.name),
          el('br'),
          e.online ? (e.busy ? 'Printing' : 'Online') : 'Offline',
          e.online && e.roll !== 'ok' ? ` · roll ${e.roll}` : '',
          el('br'),
          `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
        )
        L.circleMarker(ll, {
          radius: 9, weight: 2, color: '#001300', fillColor: colorOf(e.online, e.roll), fillOpacity: 0.9,
        }).bindPopup(popup).bindTooltip(e.printer.name).addTo(layer)
      } else {
        const n = g.entries.length
        const size = n < 10 ? 30 : 38
        const icon = L.divIcon({
          html: `<div style="width:${size}px;height:${size}px;line-height:${size - 4}px;border-radius:50%;border:2px solid #001300;background:#75b44b;color:#001300;font-weight:700;text-align:center;box-sizing:border-box">${n}</div>`,
          className: '', iconSize: [size, size],
        })
        L.marker(ll, { icon })
          .bindTooltip(g.entries.map(e => e.printer.name).join(', '))
          .on('click', () => map!.fitBounds(
            L.latLngBounds(g.entries.map(e => [e.coords!.lat, e.coords!.lon] as L.LatLngTuple)),
            { padding: [60, 60], maxZoom: 18 }))
          .addTo(layer)
      }
    }
  }

  function fitAll(): void {
    if (!map || !located.length) return
    map.invalidateSize()
    map.fitBounds(L.latLngBounds(located.map(e => [e.coords!.lat, e.coords!.lon] as L.LatLngTuple)), { padding: [50, 50], maxZoom: 15 })
    fitted = true
  }

  function refresh(): void {
    located = getServerPrinterEntries().filter(e => e.coords)
    const hadMarkers = markerCount > 0
    markerCount = located.length
    if (!map && !located.length) return
    const m = ensureMap()
    if (!(m as any)._groupHooked) {
      ;(m as any)._groupHooked = true
      m.on('zoomend', render)
    }
    if (located.length && (!fitted || !hadMarkers)) fitAll()
    render()
  }

  // Leaflet measures its container, which is 0x0 while the tab is hidden, so
  // an earlier fit was computed against the wrong size: refit once visible.
  function show(): void {
    requestAnimationFrame(() => {
      if (!map) return
      if (!userMoved) fitAll()
      else map.invalidateSize()
      render()
    })
  }

  return { root, refresh, show, hasMarkers: () => markerCount > 0 }
}
