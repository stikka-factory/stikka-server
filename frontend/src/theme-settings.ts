// One theme's colour editor (a sub-tab of the Settings tab): a colour
// dropdown per element slot and a live preview built from the real UI classes.

import { btn, el, section, slider } from './dom-helpers'
import {
  PALETTE, SLOT_GROUPS, DEFAULTS, THEME_NAMES, contrastBg, cssVars, hexOf, resolveColors,
  type SlotColors, type SlotKey, type Theme,
} from './theme-colors'

// A dropdown whose options (and its current value) are drawn in their own colour.
function colorSelect(value: string, onChange: (id: string) => void): HTMLSelectElement {
  const sel = el('select', { class: 'color-select' }) as HTMLSelectElement
  for (const c of PALETTE) {
    const o = el('option', { value: c.id }, `${c.name}  ${c.hex}`)
    o.style.color = c.hex
    o.style.backgroundColor = contrastBg(c.hex)
    sel.append(o)
  }
  const paint = (): void => {
    const hex = hexOf(sel.value)
    sel.style.color = hex
    sel.style.backgroundColor = contrastBg(hex)
  }
  sel.value = value
  paint()
  sel.addEventListener('change', () => { paint(); onChange(sel.value) })
  return sel
}

function buildPreview(): { root: HTMLElement; update: (c: SlotColors) => void } {
  const tab = (label: string, cls = ''): HTMLElement => el('button', { class: 'tab-btn ' + cls, type: 'button' }, label)
  const root = el('div', { class: 'theme-preview' },
    el('div', { class: 'theme-preview-ribbon' }, 'Fork me on GitHub'),
    el('div', { class: 'header-title' }, 'Stikka-Factory'),
    el('div', { class: 'header-subtitle' }, 'Kleben und kleben lassen'),
    el('div', { class: 'tab-bar theme-preview-tabs' }, tab('Label', 'active'), tab('Nametag'), tab('Fonts')),
    el('div', { class: 'tab-content' },
      el('details', { open: true },
        el('summary', { class: 'section-title' }, 'Section title'),
        el('div', {},
          el('h4', {}, 'Subsection title'),
          el('div', { class: 'theme-preview-text' }, 'Normal text looks like this.'),
          el('p', {}, 'Faint text looks like this.'),
        ),
        el('div', {}, slider('Slider', 0, 100, 1, 60, () => {})),
        el('div', { class: 'settings-row' },
          el('button', { class: 'btn btn-primary', type: 'button' }, 'Print Stikka'),
          el('button', { class: 'btn btn-secondary', type: 'button' }, 'Add text'),
        ),
      ),
    ),
  )
  return {
    root,
    update(c) {
      for (const [k, v] of Object.entries(cssVars(c))) root.style.setProperty(k, v)
    },
  }
}

export interface ThemeEditorHandlers {
  // Saves the changed slots (relative to the defaults) for this theme.
  save: (changes: Record<string, string>) => Promise<void>
}

export function buildThemeEditor(
  theme: Theme,
  saved: Record<string, string> | undefined,
  h: ThemeEditorHandlers,
  statusEl: { el: HTMLElement; set: (msg: string, ok: boolean) => void },
): HTMLElement {
  let colors = resolveColors(theme, saved)
  const preview = buildPreview()
  preview.update(colors)
  const selects = new Map<SlotKey, HTMLSelectElement>()

  const rows = SLOT_GROUPS.map(g =>
    el('div', { class: 'theme-slot-row' },
      el('span', { class: 'theme-slot-name' }, g.name),
      ...g.slots.map(s => {
        const sel = colorSelect(colors[s.key], id => { colors = { ...colors, [s.key]: id }; preview.update(colors) })
        selects.set(s.key, sel)
        return el('label', { class: 'theme-slot-ctl' }, el('span', {}, s.label), sel)
      }),
    ),
  )

  const changes = (): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const k of Object.keys(colors) as SlotKey[]) if (colors[k] !== DEFAULTS[theme][k]) out[k] = colors[k]
    return out
  }
  const saveBtn = btn('Save', 'btn btn-primary', () => {
    h.save(changes()).then(
      () => statusEl.set('Saved. Visitors see the change after reloading the page.', true),
      e => statusEl.set(e instanceof Error ? e.message : String(e), false),
    )
  })
  const resetBtn = btn('Reset to default', 'btn btn-outline', () => {
    colors = { ...DEFAULTS[theme] }
    for (const [k, sel] of selects) { sel.value = colors[k]; sel.dispatchEvent(new Event('change')) }
    preview.update(colors)
  })

  return el('div', { class: 'theme-editor' },
    el('div', { class: 'theme-editor-controls' },
      section(`${THEME_NAMES[theme]} colours`,
        ...rows,
        el('div', { class: 'settings-row' }, saveBtn, resetBtn),
        statusEl.el,
      ),
    ),
    el('div', { class: 'theme-editor-preview' }, section('Preview', preview.root)),
  )
}
