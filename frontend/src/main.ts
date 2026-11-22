import './layout.css'
import './style.css'
import { defaultState } from './types'
import { fetchAppInfo, fetchPrinters, fetchFonts, initTransport } from './api'
import { initApp } from './ui'
import type { SiteSettings } from './settings-tab'
import { loadStaticModeConfig, loadCustomFonts } from './static-config'
import { setThemeOverrides, applyThemeColors, isTheme, DEFAULT_THEME } from './theme-colors'

async function main(): Promise<void> {
  const appEl = document.getElementById('app')
  if (!appEl) return

  appEl.textContent = 'Loading…'

  const state = defaultState()
  const staticConfig = await loadStaticModeConfig()
  if (!staticConfig) {
    appEl.textContent = 'Missing config.json.'
    return
  }

  try {
    await initTransport(staticConfig)
  } catch (e) {
    console.warn('Could not initialize transport:', e)
    appEl.textContent = 'Could not reach the Stikka server.'
    return
  }

  let appName = 'Gostikka'
  let appSubtitle = ''
  let zplRawEnabled = true
  let cableLabelEnabled = false
  let textOverlayEnabled = true
  let site: SiteSettings = { hiddenTabs: [], hiddenThemes: [], defaultTheme: null, title: appName, subtitle: '' }

  try {
    const [info, printers, fonts] = await Promise.all([fetchAppInfo(), fetchPrinters(), fetchFonts()])
    appName = info.name
    appSubtitle = info.subtitle
    zplRawEnabled = info.zplRawEnabled
    cableLabelEnabled = info.cableLabelEnabled
    textOverlayEnabled = info.textOverlayEnabled
    site = { hiddenTabs: info.hiddenTabs ?? [], hiddenThemes: info.hiddenThemes ?? [], defaultTheme: info.defaultTheme ?? null, title: info.name, subtitle: info.subtitle, zplExampleDefault: info.zplExampleDefault, cableLabelTemplateDefault: info.cableLabelZPLTemplateDefault }
    setThemeOverrides(info.themeColors)
    if (info.zplExample) state.rawZPL = info.zplExample
    if (info.cableLabelZPLTemplate) state.cableLabelZPLTemplate = info.cableLabelZPLTemplate
    state.printers = printers
    const customFonts = loadCustomFonts()
    state.fonts = [...fonts.filter(f => !customFonts.some(c => c.name === f.name)), ...customFonts]
    if (fonts.length > 0) state.fontName = fonts[0].name
  } catch (e) {
    console.warn('Could not load config from server:', e)
  }

  document.title = appName
  applyThemeColors(isTheme(document.documentElement.dataset.theme) ? document.documentElement.dataset.theme : DEFAULT_THEME)
  await initApp(
    appEl,
    state,
    appName,
    appSubtitle,
    zplRawEnabled,
    cableLabelEnabled,
    textOverlayEnabled,
    site,
  )
}

main()
