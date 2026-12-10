// Admin tab (server mode): protected by the admin password. Lets an admin
// pick which tabs and themes visitors see, manage printers, edit templates
// and theme colours, read the server logs, and reset the print statistics.

import { THEMES, THEME_NAMES, getThemeOverrides, setThemeOverrides, applyThemeColors, type Theme } from './theme-colors'
import { buildThemeEditor } from './theme-settings'
import {
  adminLogin,
  adminLogout,
  changeAdminPassword,
  hasAdminToken,
  resetServerStats,
  saveServerSettings,
} from './server-client'
import { buildPrinterManagement } from './printer-management'
import { buildLogsView } from './logs-view'
import { btn, el, section, select, toggle } from './dom-helpers'
import { state } from './app-state'
import { DEFAULT_CABLE_LABEL_ZPL_TEMPLATE, DEFAULT_RAW_ZPL } from './types'

export interface HideableTab {
  id: string
  name: string
}

export interface SiteSettings {
  hiddenTabs: string[]
  hiddenThemes: string[]
  defaultTheme: string | null
  title: string
  subtitle: string
  // What "Reset to default" goes back to, when the server sets one.
  zplExampleDefault?: string
  cableLabelTemplateDefault?: string
}

function status(): { el: HTMLElement; set: (msg: string, ok: boolean) => void } {
  const e = el('div', { class: 'status-msg' })
  e.style.display = 'none'
  return {
    el: e,
    set(msg, ok) {
      e.textContent = msg
      e.className = 'status-msg ' + (ok ? 'status-ok' : 'status-err')
      e.style.display = msg ? '' : 'none'
    },
  }
}

export function buildSettingsTab(hideable: HideableTab[], current: SiteSettings): HTMLElement {
  const root = el('div', { class: 'tab-content' })
  // Drops the live printer-list listener and the log polling of the admin
  // view when it goes away.
  let stopAdmin: () => void = () => {}

  function showLogin(): void {
    stopAdmin()
    const msg = status()
    const input = el('input', { type: 'password', class: 'settings-input', placeholder: 'Admin password', autocomplete: 'current-password' })
    const submit = async (): Promise<void> => {
      try {
        await adminLogin(input.value)
        showAdmin()
      } catch (e) {
        msg.set(e instanceof Error ? e.message : String(e), false)
      }
    }
    input.addEventListener('keydown', e => { if (e.key === 'Enter') void submit() })
    root.replaceChildren(
      section('Admin',
        el('p', {}, 'Enter the admin password to change the site settings.'),
        el('div', { class: 'settings-row' }, input, btn('Log in', 'btn btn-primary', () => { void submit() })),
        msg.el,
      ),
    )
  }

  function showAdmin(): void {
    const shownTabs = new Set(hideable.filter(t => !current.hiddenTabs.includes(t.id)).map(t => t.id))
    const shownThemes = new Set<string>(THEMES.filter(t => !current.hiddenThemes.includes(t)))
    let defaultTheme = current.defaultTheme && shownThemes.has(current.defaultTheme) ? current.defaultTheme : [...shownThemes][0] ?? null

    // On any 401 the token is cleared by server-client; go back to the login.
    const fail = (msg: { set: (m: string, ok: boolean) => void }, e: unknown): void => {
      msg.set(e instanceof Error ? e.message : String(e), false)
      if (!hasAdminToken()) showLogin()
    }

    // ── Tabs ──
    const tabToggles = hideable.map(t => toggle(t.name, shownTabs.has(t.id), v => { v ? shownTabs.add(t.id) : shownTabs.delete(t.id) }))

    // ── Themes ──
    const defaultHolder = el('div')
    const renderDefault = (): void => {
      const options = THEMES.filter(t => shownThemes.has(t))
      if (!defaultTheme || !shownThemes.has(defaultTheme)) defaultTheme = options[0] ?? null
      defaultHolder.replaceChildren(
        options.length > 0
          ? select('Default theme', [...options], (defaultTheme ?? options[0]) as Theme, v => { defaultTheme = v })
          : el('p', { class: 'status-err' }, 'Show at least one theme.'),
      )
    }
    const themeToggles = THEMES.map(t => toggle(THEME_NAMES[t], shownThemes.has(t), v => {
      v ? shownThemes.add(t) : shownThemes.delete(t)
      renderDefault()
    }))
    renderDefault()

    // ── Title ──
    const titleInput = el('input', { type: 'text', class: 'text-input', placeholder: 'Title', maxlength: '60', autocomplete: 'off' }) as HTMLInputElement
    titleInput.value = current.title
    const subtitleInput = el('input', { type: 'text', class: 'text-input', placeholder: 'Subtitle (optional)', maxlength: '120', autocomplete: 'off' }) as HTMLInputElement
    subtitleInput.value = current.subtitle

    const saveMsg = status()
    const saveBtn = btn('Save', 'btn btn-primary', async () => {
      if (shownThemes.size === 0) { saveMsg.set('Show at least one theme.', false); return }
      if (!titleInput.value.trim()) { saveMsg.set('The title cannot be empty.', false); return }
      const settings = {
        hidden_tabs: hideable.filter(t => !shownTabs.has(t.id)).map(t => t.id),
        hidden_themes: THEMES.filter(t => !shownThemes.has(t)),
        default_theme: defaultTheme,
        title: titleInput.value.trim(),
        subtitle: subtitleInput.value.trim(),
      }
      try {
        await saveServerSettings(settings)
        current = { ...current, hiddenTabs: settings.hidden_tabs, hiddenThemes: settings.hidden_themes, defaultTheme: settings.default_theme, title: settings.title, subtitle: settings.subtitle }
        saveMsg.set('Saved. Visitors see the change after reloading the page.', true)
      } catch (e) {
        fail(saveMsg, e)
      }
    })

    // ── Printers (remote management sub-tab) ──
    stopAdmin()
    const management = buildPrinterManagement(status, fail)
    const logsView = buildLogsView(status, fail)
    stopAdmin = () => {
      management.stop()
      logsView.stop()
    }

    // ── Templates (Raw ZPL and Cable label tabs) ──
    const templateEditor = (
      title: string,
      help: string,
      get: () => string,
      set: (v: string) => void,
      fallback: string,
      key: 'zpl_example' | 'cable_label_zpl_template',
    ): HTMLElement => {
      const area = el('textarea', { class: 'zpl-textarea', rows: 10 }) as HTMLTextAreaElement
      area.spellcheck = false
      area.value = get()
      const msg = status()
      const save = async (value: string | null): Promise<void> => {
        try {
          await saveServerSettings({ hidden_tabs: current.hiddenTabs, hidden_themes: current.hiddenThemes, default_theme: current.defaultTheme, [key]: value })
          set(value ?? fallback)
          area.value = get()
          msg.set(value === null ? 'Back to the default.' : 'Saved. Visitors see the change after reloading the page.', true)
        } catch (e) {
          fail(msg, e)
        }
      }
      return section(title,
        el('p', {}, help),
        area,
        el('div', { class: 'settings-row' },
          btn('Save', 'btn btn-primary', () => { void save(area.value.trim() ? area.value : null) }),
          btn('Reset to default', 'btn btn-outline', () => { void save(null) }),
        ),
        msg.el,
      )
    }
    const templatesView = el('div', {},
      templateEditor(
        'Raw ZPL example',
        'The ZPL the Raw ZPL tab starts with.',
        () => state.rawZPL, v => { state.rawZPL = v }, current.zplExampleDefault || DEFAULT_RAW_ZPL, 'zpl_example',
      ),
      templateEditor(
        'Cable label template',
        'The ZPL the Cable label tab prints. $input1$ and $input2$ are replaced by the two lines of text.',
        () => state.cableLabelZPLTemplate, v => { state.cableLabelZPLTemplate = v },
        current.cableLabelTemplateDefault || DEFAULT_CABLE_LABEL_ZPL_TEMPLATE, 'cable_label_zpl_template',
      ),
    )

    // ── Theme colours (one sub-tab per theme) ──
    const themeViews = THEMES.map(t => ({
      name: THEME_NAMES[t],
      view: buildThemeEditor(t, getThemeOverrides()[t], {
        save: async changes => {
          const all = { ...getThemeOverrides() }
          if (Object.keys(changes).length > 0) all[t] = changes
          else delete all[t]
          await saveServerSettings({ hidden_tabs: current.hiddenTabs, hidden_themes: current.hiddenThemes, default_theme: current.defaultTheme, theme_colors: all })
          setThemeOverrides(all)
          if (document.documentElement.dataset.theme === t) applyThemeColors(t)
        },
      }, status()),
    }))

    // ── Stats ──
    const statsMsg = status()
    const resetBtn = btn('Reset statistics', 'btn btn-danger', async () => {
      if (!window.confirm('Reset all print statistics to zero? This cannot be undone.')) return
      try {
        await resetServerStats()
        statsMsg.set('Statistics reset.', true)
      } catch (e) {
        fail(statsMsg, e)
      }
    })

    // ── Password ──
    const pwInput = el('input', { type: 'password', class: 'text-input', placeholder: 'New admin password (min. 12 characters)', autocomplete: 'new-password' }) as HTMLInputElement
    const pwInput2 = el('input', { type: 'password', class: 'text-input', placeholder: 'Repeat new password', autocomplete: 'new-password' }) as HTMLInputElement
    const pwMsg = status()
    const pwBtn = btn('Change password', 'btn btn-primary', async () => {
      if (pwInput.value.length < 12) { pwMsg.set('The password needs at least 12 characters.', false); return }
      if (pwInput.value !== pwInput2.value) { pwMsg.set('The passwords do not match.', false); return }
      try {
        await changeAdminPassword(pwInput.value)
        pwInput.value = ''
        pwInput2.value = ''
        pwMsg.set('Password changed. It replaces the one in the server configuration.', true)
      } catch (e) {
        fail(pwMsg, e)
      }
    })

    const siteView = el('div', {},
      section('Title',
        el('p', {}, 'Shown in the header and the browser tab.'),
        titleInput,
        subtitleInput,
      ),
      section('Visible tabs',
        el('p', {}, 'The Label and Admin tabs are always shown.'),
        el('div', { class: 'toggle-row' }, ...tabToggles),
      ),
      section('Themes',
        el('div', { class: 'toggle-row' }, ...themeToggles),
        defaultHolder,
      ),
      section('Save',
        el('p', {}, 'Saves the title, visible tabs and themes.'),
        el('div', { class: 'settings-row' }, saveBtn),
        saveMsg.el,
      )
    )
    const sessionSection = section('Session',
      el('div', { class: 'settings-row' }, btn('Log out', 'btn btn-outline', () => {
        adminLogout()
        showLogin()
      })),
    )
    siteView.append(
      section('Statistics',
        el('div', { class: 'settings-row' }, resetBtn),
        statsMsg.el,
      ),
      section('Admin password',
        pwInput,
        pwInput2,
        el('div', { class: 'settings-row' }, pwBtn),
        pwMsg.el,
      ),
      sessionSection,
    )

    // Sub-tabs: Site (look and feel, password), Printers (remote management),
    // Logs, Templates and one per theme.
    const views: Array<{ name: string; view: HTMLElement }> = [
      { name: 'Site', view: siteView },
      { name: 'Printers', view: management.el },
      { name: 'Logs', view: logsView.el },
      { name: 'Templates', view: templatesView },
      ...themeViews,
    ]
    const subBtns = views.map(({ name }, i) => btn(name, 'tab-btn' + (i === 0 ? ' active' : ''), () => selectView(i)))
    const body = el('div')
    const selectView = (i: number): void => {
      subBtns.forEach((b, j) => b.classList.toggle('active', j === i))
      body.replaceChildren(views[i].view)
      // Poll the logs only while their sub-tab is shown.
      if (views[i].view === logsView.el) logsView.start()
      else logsView.stop()
    }
    root.replaceChildren(el('div', { class: 'tab-bar settings-subtabs' }, ...subBtns), body)
    selectView(0)
  }

  if (hasAdminToken()) showAdmin()
  else showLogin()
  return root
}
