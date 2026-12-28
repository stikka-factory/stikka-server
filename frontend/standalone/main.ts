import '../src/layout.css'
import '../src/style.css'
import '../public/themes/mallory.css'
import './standalone.css'
import { defaultState } from '../src/types'
import { initApp } from '../src/ui'
import { applyThemeColors, isTheme, DEFAULT_THEME } from '../src/theme-colors'
import { el, btn } from '../src/dom-helpers'
import { schedulePreview } from '../src/preview'
import { currentPrinters, printersChanged, startPrinter } from './api'
import { choosePrinter, usbSupported } from './usb'
import { driver } from '#driver'
import { label, saveLabel } from './settings'
import { startFonts, fontsSupported, loadInstalledFonts, addFontSearch } from './fonts'

const ZPL_EXAMPLE = '^XA\n^CFA,30\n^FO50,20\n^FD$Title$^FS\n\n^FO50,70\n^BQN,2,3,Q,7\n^FDQA,$Code$^FS\n\n^FO50,200\n^BCN,45,Y,N,N,A\n^FD$Code$^FS\n^XZ'

// Connect button, the printer's own controls, copies and fonts, above both views.
function buildPrinterBar(): HTMLElement {
  const status = el('div', { class: 'status-msg hidden' })
  const fail = (e: unknown): void => {
    status.textContent = e instanceof Error ? e.message : String(e)
    status.className = 'status-msg status-err'
  }

  // Redraws the controls, the preview and every printer list.
  const changed = (): void => {
    own.refresh()
    printersChanged()
    schedulePreview()
  }
  const own = driver.bar(changed)

  const connect = btn('Connect printer', 'btn btn-primary', () => {
    status.className = 'status-msg hidden'
    choosePrinter().catch(fail)
  })

  const copies = el('input', { type: 'number', class: 'text-input', min: '1', max: '999', step: '1', value: String(label.copies) })
  copies.addEventListener('change', () => {
    const v = Math.floor(Number(copies.value))
    if (!(v >= 1 && v <= 999)) { copies.value = String(label.copies); return }
    label.copies = v
    saveLabel()
  })

  const fonts = btn('Load installed fonts', 'btn btn-outline', () => { void loadFonts() })
  async function loadFonts(): Promise<void> {
    fonts.disabled = true
    fonts.textContent = 'Loading fonts…'
    try {
      await loadInstalledFonts()
      fonts.classList.add('hidden')
    } catch (e) {
      fonts.disabled = false
      fonts.textContent = 'Load installed fonts'
      fail(e)
    }
  }
  if (!fontsSupported()) fonts.disabled = true
  else {
    // Without asking again if permission was granted on an earlier visit.
    navigator.permissions.query({ name: 'local-fonts' as PermissionName })
      .then(p => { if (p.state === 'granted') void loadFonts() })
      .catch(() => {})
  }

  own.refresh()
  if (usbSupported()) startPrinter(changed).catch(fail)
  else {
    connect.disabled = true
    fail('This browser has no WebUSB. Use Chrome or Edge.')
  }

  return el('div', { class: 'printer-bar' },
    el('div', { class: 'printer-bar-row' },
      connect,
      ...own.fields,
      el('label', { class: 'bar-field' }, 'Copies', copies),
      fonts,
    ),
    status,
  )
}

async function main(): Promise<void> {
  const appEl = document.getElementById('app')!
  const state = defaultState()
  state.fonts = startFonts()
  state.printers = currentPrinters()
  state.rawZPL = ZPL_EXAMPLE

  addFontSearch()
  const theme = document.documentElement.dataset.theme
  applyThemeColors(isTheme(theme) ? theme : DEFAULT_THEME)

  const site = { hiddenTabs: ['citizen', 'map', 'esp32-flasher'], hiddenThemes: [], defaultTheme: null, title: 'Stikka Lokaal', subtitle: 'Von hier. Für dich.' }
  await initApp(appEl, state, site.title, site.subtitle, driver.zplTab, true, site)
  document.documentElement.classList.toggle('one-printer', !driver.zplTab)

  // The Admin tab is always built; there is nothing to administer here.
  for (const tab of appEl.querySelectorAll('.tab-btn')) if (tab.textContent === 'Admin') tab.remove()
  appEl.querySelector('.app-main')!.prepend(buildPrinterBar())
}

void main()
