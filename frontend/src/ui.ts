/**
 * ui.ts — Wires up the app shell: state, the printer selector, print/
 * download, the tab bar, and composes the panel/tab builders below into
 * the final page.
 *
 * No external framework — plain DOM manipulation with TypeScript.
 */

import type { AppState, PrinterInfo } from './types'
import { renderLabel, loadAllFonts } from './editor'
import { saveTheme, applyTheme, getStoredTheme, isTheme, THEMES, type Theme } from './static-config'
import { DEFAULT_THEME } from './theme-colors'
import * as api from './api'
import { state, setAppState } from './app-state'
import { setPreviewCanvas, schedulePreview } from './preview'
import { revokeSource, handleFileUpload, buildImageControls } from './image-controls'
import { buildWebcamDialog } from './webcam-dialog'
import { buildTextOverlaySection } from './text-overlay'
import { buildBarcodeControls } from './barcode-controls'
import { buildZPLTab } from './zpl-tab'
import { buildESP32FlasherTab } from './esp32-flasher-tab'
import { buildFontsTab } from './fonts-tab'
import { buildAboutTab } from './about-tab'
import { buildMapTab } from './map-tab'
import { getServerPrinterEntries, onServerPrintersChanged } from './server-client'
import { buildNametagTab } from './nametag-tab'
import { buildCitizenTab } from './citizen-tab'
import { buildSettingsTab, type SiteSettings } from './settings-tab'
import { el, select, btn } from './dom-helpers'

// Lowercase, dashes instead of anything else — used to match a printer name
// against the `#<slug>` URL fragment regardless of exact casing/punctuation.
function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

// ── Tab links ────────────────────────────────────────────────────────────────
// `#<name>` in the URL opens that tab, e.g. https://stikka.party/#citizen.
// Tab id -> name in the URL (ids not listed use their id).
const TAB_URL_NAMES: Record<string, string> = { 'raw-zpl': 'zpl', 'esp32-flasher': 'add-printer', settings: 'admin' }
const tabURLName = (id: string): string => TAB_URL_NAMES[id] ?? id
// The tab id a URL hash names, if any (its URL name or its id).
function tabIdFromHash(hash: string, ids: string[]): string | null {
  let h = hash.replace(/^#/, '')
  try { h = decodeURIComponent(h) } catch { /* keep as is */ }
  h = h.toLowerCase()
  return ids.find(id => tabURLName(id) === h || id === h) ?? null
}

// ── Main app builder ─────────────────────────────────────────────────────────

export async function initApp(
  appEl: HTMLElement,
  initialState: AppState,
  appName = 'Gostikka',
  appSubtitle = '',
  zplRawEnabled = true,
  textOverlayEnabled = true,
  site: SiteSettings = { hiddenTabs: [], hiddenThemes: [], defaultTheme: null, title: appName, subtitle: appSubtitle },
): Promise<void> {
  setAppState(initialState)
  await loadAllFonts(state.fonts)

  const printerLabel = (p: PrinterInfo): string => {
    const shape = p.label.length > 0
      ? `${p.label.width}×${p.label.length}mm`
      : `${p.label.width}mm endless`
    const serial = p.serial ? ` · ${p.serial}` : ''
    const details = p.details ? ` (${p.details})` : ''
    return `${p.name}${serial}${details} · ${p.label.isRound ? 'ø' : ''}${shape}`
  }

  // ── Webcam ──
  const webcam = buildWebcamDialog(dataURL => {
    revokeSource()
    state.sourceImageURL = dataURL
    state.imageSourceKind = 'webcam'
    schedulePreview()
  })

  // ── Preview canvas ──
  const previewCanvas = el('canvas', { class: 'preview-canvas' })
  setPreviewCanvas(previewCanvas)

  // ── File upload zone ──
  const uploadInput = el('input', { type: 'file', accept: 'image/*,.pdf', class: 'hidden', id: 'upload-input' })
  uploadInput.addEventListener('change', () => {
    const f = (uploadInput as HTMLInputElement).files?.[0]
    if (f) void handleFileUpload(f)
  })
  const uploadZone = el('label', { for: 'upload-input', class: 'upload-zone' },
    uploadInput,
    el('span', {}, 'Click or drop image / PDF'),
  )
  uploadZone.addEventListener('dragover', e => { e.preventDefault(); uploadZone.classList.add('drag-over') })
  uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('drag-over'))
  uploadZone.addEventListener('drop', e => {
    e.preventDefault()
    uploadZone.classList.remove('drag-over')
    const f = (e as DragEvent).dataTransfer?.files[0]
    if (f) void handleFileUpload(f)
  })

  // ── Printer selector ──
  // `#<slug>` in the URL preselects a printer once it shows up in the
  // (async, discovery-driven) printer list; cleared once matched so it
  // doesn't keep overriding a later manual selection. Matching is done on
  // slugified names (lowercase, `-` instead of any special/space char), so
  // e.g. `#my-printer-1` matches a printer literally named "My Printer #1".
  // A tab's name (#citizen, see TAB_URL_NAMES) opens that tab instead.
  const rawHashSlug = window.location.hash.slice(1)
  let pendingPrinterSlug: string | null = null
  const ALL_TAB_IDS = ['label', 'nametag', 'citizen', 'raw-zpl', 'map', 'about', 'esp32-flasher', 'fonts', 'settings']
  if (rawHashSlug && !tabIdFromHash(rawHashSlug, ALL_TAB_IDS)) {
    try { pendingPrinterSlug = slugify(decodeURIComponent(rawHashSlug)) }
    catch { pendingPrinterSlug = slugify(rawHashSlug) }
  }
  const printerSel = el('select', { class: 'printer-select' })
  const printerStateEl = el('div', { class: 'status-msg hidden' })

  function renderPrinterOptions(): void {
    printerSel.innerHTML = ''
    if (!state.printers.length) {
      printerSel.append(el('option', { value: '-1' }, '(no printers online)'))
      state.selectedPrinterIndex = -1
      return
    }
    state.printers.forEach((p, i) => {
      const o = el('option', { value: String(i) }, printerLabel(p))
      if (i === state.selectedPrinterIndex) o.setAttribute('selected', '')
      printerSel.append(o)
    })
  }

  function updatePrinterStateHint(): void {
    const conn = api.getConnectionState()
    if (!conn.connected) {
      const reason = conn.lastError ? ` (${conn.lastError})` : ''
      printerStateEl.textContent = `Disconnected from ${api.getConnectionLabel()}${reason}`
      printerStateEl.className = 'status-msg status-err'
      printerStateEl.classList.remove('hidden')
      return
    }

    const meta = api.getPrinterMetaByIndex(state.selectedPrinterIndex)
    if (!meta) {
      printerStateEl.textContent = 'Waiting for printer status ...'
      printerStateEl.className = 'status-msg status-err'
      printerStateEl.classList.remove('hidden')
      return
    }
    if (meta.online && !meta.busy && !meta.lastError && meta.roll === 'ok') {
      printerStateEl.classList.add('hidden')
      return
    }
    const mode = meta.online ? (meta.busy ? 'busy' : 'online') : 'offline'
    const extra = meta.lastError ? ` · ${meta.lastError}` : ''
    const roll = meta.roll === 'ok' ? '' : ` · label roll ${meta.roll}`
    printerStateEl.textContent = `Printer state: ${mode}${extra}${roll}`
    printerStateEl.className = 'status-msg ' + (meta.online ? 'status-ok' : 'status-err')
    printerStateEl.classList.remove('hidden')
  }

  // Takes a new printer list, keeping the selection on the same printer by
  // name, or moving it to the printer the URL names once that one is online.
  function applyPrinterList(printers: PrinterInfo[], currentName: string): void {
    state.printers = printers
    if (!printers.length) {
      state.selectedPrinterIndex = -1
      return
    }
    const urlMatch = pendingPrinterSlug
      ? printers.findIndex(p => slugify(p.name) === pendingPrinterSlug)
      : -1
    if (urlMatch >= 0) {
      state.selectedPrinterIndex = urlMatch
      pendingPrinterSlug = null
    } else {
      const match = printers.findIndex(p => p.name === currentName)
      state.selectedPrinterIndex = match >= 0 ? match : 0
    }
  }

  // The first snapshot is usually in before the UI is built: match the URL
  // against it now, not only on the next printer.updated event.
  applyPrinterList(state.printers, state.printers[state.selectedPrinterIndex]?.name ?? '')
  renderPrinterOptions()

  printerSel.addEventListener('change', () => {
    state.selectedPrinterIndex = parseInt((printerSel as HTMLSelectElement).value)
    updatePrinterStateHint()
    schedulePreview()
  })

  const printerSubscription = api.subscribePrinters((printers) => {
    applyPrinterList(printers, state.printers[state.selectedPrinterIndex]?.name ?? '')
    renderPrinterOptions()
    updatePrinterStateHint()
    schedulePreview()
  })

  window.addEventListener('beforeunload', () => printerSubscription(), { once: true })
  updatePrinterStateHint()

  // ── Print / Download buttons ──
  const statusEl = el('div', { class: 'status-msg hidden' })
  let statusTimer: number | null = null

  function showStatus(msg: string, ok: boolean, autoDismissMs = 3500): void {
    if (statusTimer !== null) clearTimeout(statusTimer)
    statusEl.textContent = msg
    statusEl.className = 'status-msg ' + (ok ? 'status-ok' : 'status-err')
    statusEl.classList.remove('hidden')
    if (autoDismissMs > 0) {
      statusTimer = window.setTimeout(() => statusEl.classList.add('hidden'), autoDismissMs)
    }
  }

  const printBtn = btn('Print Stikka', 'btn btn-primary btn-large', async () => {
    const printer = state.printers[state.selectedPrinterIndex]
    if (!printer) { alert('Select a printer.'); return }
    printBtn.disabled = true
    statusEl.classList.add('hidden')
    try {
      const rendered = await renderLabel(state, printer)
      console.log(`[print] rendered canvas: ${rendered.width}x${rendered.height}px, printer.dpi=${printer.dpi}, label=${printer.label.width}x${printer.label.length}mm, dither=${state.ditherPreview}`)
      await api.printImage(printer.index, rendered.toDataURL('image/png'))
      await api.recordPrint(state.imageSourceKind, printer.index)
      showStatus('Print job sent!', true)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      showStatus('Print error: ' + msg, false, 0)  // 0 = stay visible until next action
    } finally {
      printBtn.disabled = false
    }
  })

  const downloadBtn = btn('Download', 'btn btn-outline btn-large', async () => {
    const printer = state.printers[state.selectedPrinterIndex]
    if (!printer) { alert('Select a printer.'); return }
    downloadBtn.disabled = true
    try {
      const rendered = await renderLabel(state, printer)
      const a = el('a', { download: 'stikka.png', href: rendered.toDataURL('image/png') })
      a.click()
    } finally {
      downloadBtn.disabled = false
    }
  })

  // ── Tab system ──
  // Tabs an admin can hide from the Admin tab, by stable id. Label and
  // Admin are always shown so nobody (the admin included) gets locked out.
  // Admin keeps the id 'settings' it had under its old name.
  const hidden = new Set(site.hiddenTabs)
  const hideableTabs = [
    { id: 'nametag', name: 'Nametag' },
    { id: 'citizen', name: '40c3 Citizen' },
    ...(zplRawEnabled ? [{ id: 'raw-zpl', name: 'ZPL' }] : []),
    { id: 'map', name: 'Map' },
    { id: 'about', name: 'About' },
    { id: 'esp32-flasher', name: 'Add printer' },
    { id: 'fonts', name: 'Fonts' },
  ]
  const tabDefs: Array<{ id: string; name: string; panelId: string }> = [
    { id: 'label', name: 'Label', panelId: 'tab-label' },
    { id: 'nametag', name: 'Nametag', panelId: 'tab-nametag' },
    { id: 'citizen', name: '40c3 Citizen', panelId: 'tab-citizen' },
    { id: 'raw-zpl', name: 'ZPL', panelId: 'tab-zpl' },
    { id: 'map', name: 'Map', panelId: 'tab-map' },
    { id: 'about', name: 'About', panelId: 'tab-about' },
    { id: 'esp32-flasher', name: 'Add printer', panelId: 'tab-esp32-flasher' },
    { id: 'fonts', name: 'Fonts', panelId: 'tab-fonts' },
    { id: 'settings', name: 'Admin', panelId: 'tab-settings' },
  ]
  const tabEnabled = (id: string): boolean => {
    if (id === 'raw-zpl') return zplRawEnabled && !hidden.has(id)
    return id === 'label' || id === 'settings' || !hidden.has(id)
  }
  const allTabs: Array<{ id: string; name: string; panel: HTMLElement }> = tabDefs
    .filter(t => tabEnabled(t.id))
    .map((t, i) => ({ id: t.id, name: t.name, panel: el('div', { class: 'tab-panel' + (i === 0 ? ' active' : ''), id: t.panelId }) }))
  const rightTabNames = new Set(['Add printer', 'Fonts', 'Admin'])
  const firstRightTabIndex = allTabs.findIndex(t => rightTabNames.has(t.name))
  const tabBtns: HTMLButtonElement[] = []
  const tabPanels = allTabs.map(t => t.panel)

  allTabs.forEach(({ id, name }, i) => {
    const isRightGroup = rightTabNames.has(name)
    const isRightStart = i === firstRightTabIndex
    const b = el('button', {
      class: 'tab-btn'
        + (i === 0 ? ' active' : '')
        + (isRightGroup ? ' tab-btn-right-group' : '')
        + (isRightStart ? ' tab-btn-right' : ''),
    }, name)
    b.addEventListener('click', () => {
      tabBtns.forEach(tb => tb.classList.remove('active'))
      tabPanels.forEach(tp => tp.classList.remove('active'))
      b.classList.add('active')
      tabPanels[i].classList.add('active')
      // Keep the address bar on this tab, so it can be copied as a link. The
      // first tab is the plain URL. replaceState: no history entry per click.
      const hash = i === 0 ? '' : `#${tabURLName(id)}`
      if (window.location.hash !== hash) history.replaceState(null, '', `${window.location.pathname}${window.location.search}${hash}`)
    })
    tabBtns.push(b)
  })
  // Opens the tab the URL names (on load, and when the hash is edited).
  const openTabFromHash = (): void => {
    const id = tabIdFromHash(window.location.hash, allTabs.map(t => t.id))
    const b = id ? tabBtns[allTabs.findIndex(t => t.id === id)] : undefined
    if (b && b.style.display !== 'none') b.click() // the Map tab hides while no printer has a location
  }
  window.addEventListener('hashchange', openTabFromHash)

  // ── Theme control ──
  const themeAttr = document.documentElement.dataset.theme
  // Admins can hide themes and set the default (Admin tab). A visitor who
  // never chose one gets the default; one whose choice was hidden falls back.
  const allowedThemes = THEMES.filter(t => !site.hiddenThemes.includes(t))
  const fallbackTheme: Theme = isTheme(site.defaultTheme) && allowedThemes.includes(site.defaultTheme)
    ? site.defaultTheme
    : allowedThemes[0] ?? DEFAULT_THEME
  let currentTheme: Theme = isTheme(themeAttr) ? themeAttr : DEFAULT_THEME
  if (getStoredTheme() === null || !allowedThemes.includes(currentTheme)) {
    currentTheme = fallbackTheme
    applyTheme(currentTheme)
  }
  const themeSelect = select<Theme>('Theme', [...allowedThemes], currentTheme, v => {
    applyTheme(v)
    saveTheme(v)
  })
  themeSelect.classList.add('theme-select-row')

  // ── Label tab layout ──
  const labelTab = tabPanels[0]
  labelTab.append(
    // Printer row
    el('div', { class: 'printer-row' },
      printerSel,
      downloadBtn,
      printBtn,
    ),
    statusEl,
    printerStateEl,
    el('hr', {}),
    // Main grid: preview | controls
    el('div', { class: 'main-grid' },
      // Left: preview + upload
      el('div', { class: 'preview-col' },
        el('div', { class: 'preview-wrap' }, previewCanvas),
        uploadZone,
      ),
      // Right: control panels
      el('div', { class: 'controls-col' },
        buildImageControls(webcam),
        ...(textOverlayEnabled ? [buildTextOverlaySection()] : []),
        buildBarcodeControls(),
      ),
    ),
  )

  // ── Other tabs ──
  // A hidden tab has no panel, so each builder only runs when its tab exists.
  const getPanel = (id: string) => tabPanels.find(p => p.id === id)
  getPanel('tab-nametag')?.append(buildNametagTab())
  getPanel('tab-citizen')?.append(buildCitizenTab(dataURL => {
    // Hand the face to the Label tab as its source image, then switch to it.
    revokeSource()
    state.sourceImageURL = dataURL
    state.imageSourceKind = 'upload'
    schedulePreview()
    tabBtns[0].click()
  }))
  getPanel('tab-zpl')?.append(buildZPLTab())
  getPanel('tab-esp32-flasher')?.append(buildESP32FlasherTab())
  const mapPanel = getPanel('tab-map')
  if (mapPanel) {
    const mapTab = buildMapTab()
    mapPanel.append(mapTab.root)
    const mapBtn = tabBtns[tabPanels.indexOf(mapPanel)]
    // The tab only exists while some printer has coordinates.
    const syncMapTab = (): void => {
      const has = mapTab.hasMarkers()
      mapBtn.style.display = has ? '' : 'none'
      if (!has && mapPanel.classList.contains('active')) tabBtns[0].click()
    }
    mapBtn.addEventListener('click', () => mapTab.show())
    onServerPrintersChanged(() => { mapTab.refresh(); syncMapTab() })
    mapTab.refresh()
    syncMapTab()
  }
  getPanel('tab-about')?.append(buildAboutTab())
  getPanel('tab-fonts')?.append(buildFontsTab())
  getPanel('tab-settings')?.append(buildSettingsTab(hideableTabs, site))

  // ── Root structure ──
  appEl.innerHTML = ''
  appEl.append(
    el('div', { class: 'github-ribbon' },
      el('a', {
        href: api.getSourceRepoURL(),
        target: '_blank',
        rel: 'noopener noreferrer',
        'aria-label': 'Fork me on GitHub',
      }, 'Fork me on GitHub'),
    ),
    el('header', { class: 'app-header' },
      el('div', { class: 'header-title' }, appName),
      ...(appSubtitle ? [el('div', { class: 'header-subtitle' }, appSubtitle)] : []),
    ),
    el('main', { class: 'app-main' },
      el('div', { class: 'tab-bar' }, ...tabBtns, ...(allowedThemes.length > 1 ? [themeSelect] : [])),
      ...tabPanels,
    ),
  )

  // Initial preview
  schedulePreview()
  // After the Map tab has decided whether it's shown.
  openTabFromHash()
}
