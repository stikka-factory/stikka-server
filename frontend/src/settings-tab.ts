// Settings tab (server mode): protected by the admin password. Lets an admin
// pick which tabs and themes visitors see, delete printers that are no
// longer in use, and reset the print statistics.

import { THEMES } from './static-config'
import {
  adminLogin,
  adminLogout,
  changeAdminPassword,
  deleteServerPrinter,
  getServerPrinterEntries,
  hasAdminToken,
  onServerPrintersChanged,
  resetServerStats,
  saveServerSettings,
} from './server-client'
import { btn, el, section, select, toggle } from './dom-helpers'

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
  // Drops the live printer-list listener of the admin view when it goes away.
  let stopPrinters: () => void = () => {}

  function showLogin(): void {
    stopPrinters()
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
      section('Settings',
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
          ? select('Default theme', [...options], (defaultTheme ?? options[0]) as (typeof THEMES)[number], v => { defaultTheme = v })
          : el('p', { class: 'status-err' }, 'Show at least one theme.'),
      )
    }
    const themeToggles = THEMES.map(t => toggle(t, shownThemes.has(t), v => {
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
        current = { hiddenTabs: settings.hidden_tabs, hiddenThemes: settings.hidden_themes, defaultTheme: settings.default_theme, title: settings.title, subtitle: settings.subtitle }
        saveMsg.set('Saved. Visitors see the change after reloading the page.', true)
      } catch (e) {
        fail(saveMsg, e)
      }
    })

    // ── Printers ──
    const printersEl = el('div', { class: 'settings-printers' })
    const printerMsg = status()
    const removePrinter = async (nodeId: string, name: string): Promise<void> => {
      if (!window.confirm(`Delete printer "${name}"? It has to be paired again to be used.`)) return
      try {
        await deleteServerPrinter(nodeId)
        printerMsg.set(`Deleted "${name}".`, true)
      } catch (e) {
        fail(printerMsg, e)
      }
    }
    const renderPrinters = (): void => {
      const offline = getServerPrinterEntries().filter(p => !p.online && p.printer.nodeId)
      if (offline.length === 0) {
        printersEl.replaceChildren(el('p', {}, 'No offline printers.'))
        return
      }
      printersEl.replaceChildren(
        ...offline.map(p => el('div', { class: 'settings-row' },
          el('span', { class: 'settings-grow' }, p.printer.name),
          btn('Delete', 'btn btn-danger btn-small', () => { void removePrinter(p.printer.nodeId ?? '', p.printer.name) }),
        )),
      )
    }
    renderPrinters()
    stopPrinters()
    stopPrinters = onServerPrintersChanged(renderPrinters)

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

    root.replaceChildren(
      section('Title',
        el('p', {}, 'Shown in the header and the browser tab.'),
        titleInput,
        subtitleInput,
      ),
      section('Visible tabs',
        el('p', {}, 'The Label and Settings tabs are always shown.'),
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
      ),
      section('Unused printers',
        el('p', {}, 'Printers that are currently offline. Deleting one revokes it.'),
        printersEl,
        printerMsg.el,
      ),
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
      section('Session',
        el('div', { class: 'settings-row' }, btn('Log out', 'btn btn-outline', () => {
          adminLogout()
          showLogin()
        })),
      ),
    )
  }

  if (hasAdminToken()) showAdmin()
  else showLogin()
  return root
}
