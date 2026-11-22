// Theme colours. Each theme has a set of "slots" (one per UI element, some
// with a background and a text colour); each slot holds a colour from the
// shared palette. The admin edits them in Settings, the server stores the
// choices per theme, and everything is applied as CSS custom properties.

export interface PaletteColor { id: string; name: string; hex: string }

// Colours from the Styleguide.
export const PALETTE: PaletteColor[] = [
  { id: 'dark', name: 'Dark', hex: '#031202' },
  { id: 'neutral', name: 'Neutral', hex: '#DFEED5' },
  { id: 'primary', name: 'Primary', hex: '#75B54B' },
  { id: 'additional-01', name: 'Additional 01', hex: '#13AEA3' },
  { id: 'additional-02', name: 'Additional 02', hex: '#999FCD' },
  { id: 'additional-03', name: 'Additional 03', hex: '#B78FBF' },
  { id: 'additional-04', name: 'Additional 04', hex: '#EB5D9D' },
  { id: 'additional-05', name: 'Additional 05', hex: '#EB6F83' },
  { id: 'additional-06', name: 'Additional 06', hex: '#F28931' },
  { id: 'additional-07', name: 'Additional 07', hex: '#FAB93E' },
  { id: 'additional-08', name: 'Additional 08', hex: '#7EAE83' },
  { id: 'additional-09', name: 'Additional 09', hex: '#3B5831' },
  { id: 'additional-10', name: 'Additional 10', hex: '#B69D93' },
  { id: 'additional-11', name: 'Additional 11', hex: '#584744' },
]

export const hexOf = (id: string): string => PALETTE.find(c => c.id === id)?.hex ?? '#ff00ff'

// Readable backdrop for a colour swatch/option: light colours on dark and the other way round.
export function contrastBg(hex: string): string {
  const n = parseInt(hex.slice(1), 16)
  const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255
  return lum > 0.55 ? '#031202' : '#DFEED5'
}

export type SlotKey =
  | 'pageBg' | 'border' | 'text' | 'textFaint'
  | 'btnPrimaryBg' | 'btnPrimaryFg' | 'btnSecondaryBg' | 'btnSecondaryFg'
  | 'title' | 'subtitle'
  | 'tabActiveBg' | 'tabActiveFg' | 'tabInactiveFg'
  | 'ribbonBg' | 'ribbonFg'
  | 'sectionBg' | 'sectionFg' | 'subsection'
  | 'sliderFg'

export interface SlotGroup { name: string; slots: Array<{ key: SlotKey; label: string }> }

export const SLOT_GROUPS: SlotGroup[] = [
  { name: 'Page', slots: [
    { key: 'pageBg', label: 'Background' },
    { key: 'border', label: 'Lines and borders' },
  ] },
  { name: 'Button primary', slots: [{ key: 'btnPrimaryBg', label: 'Fill' }, { key: 'btnPrimaryFg', label: 'Text' }] },
  { name: 'Button secondary', slots: [{ key: 'btnSecondaryBg', label: 'Fill' }, { key: 'btnSecondaryFg', label: 'Text' }] },
  { name: 'Page title', slots: [{ key: 'title', label: 'Text' }] },
  { name: 'Page subtitle', slots: [{ key: 'subtitle', label: 'Text' }] },
  { name: 'Active tab', slots: [{ key: 'tabActiveBg', label: 'Fill' }, { key: 'tabActiveFg', label: 'Text' }] },
  { name: 'Inactive tab', slots: [{ key: 'tabInactiveFg', label: 'Text' }] },
  { name: 'GitHub ribbon', slots: [{ key: 'ribbonBg', label: 'Fill' }, { key: 'ribbonFg', label: 'Text' }] },
  { name: 'Section title', slots: [{ key: 'sectionBg', label: 'Fill' }, { key: 'sectionFg', label: 'Text' }] },
  { name: 'Subsection title', slots: [{ key: 'subsection', label: 'Text' }] },
  { name: 'Text', slots: [{ key: 'text', label: 'Text' }] },
  { name: 'Text faint', slots: [{ key: 'textFaint', label: 'Text' }] },
  { name: 'Slider', slots: [{ key: 'sliderFg', label: 'Colour (track is 50% of it)' }] },
]

export type SlotColors = Record<SlotKey, string>

// 2 light (Alice, Bob) and 2 dark (Eve, Mallory) themes.
export const THEME_NAMES = {
  alice: 'Alice',
  bob: 'Bob',
  eve: 'Eve',
  mallory: 'Mallory',
} as const
export type Theme = keyof typeof THEME_NAMES
export const THEMES = Object.keys(THEME_NAMES) as Theme[]
export const DEFAULT_THEME: Theme = 'eve'

export function isTheme(v: unknown): v is Theme {
  return typeof v === 'string' && v in THEME_NAMES
}

function make(bg: string, text: string, faint: string, accent: string, secondary: string): SlotColors {
  return {
    pageBg: bg, border: accent, text, textFaint: faint,
    btnPrimaryBg: accent, btnPrimaryFg: bg, btnSecondaryBg: secondary, btnSecondaryFg: bg,
    title: accent, subtitle: text,
    tabActiveBg: accent, tabActiveFg: bg, tabInactiveFg: text,
    ribbonBg: accent, ribbonFg: bg,
    sectionBg: accent, sectionFg: bg, subsection: accent,
    sliderFg: accent,
  }
}

export const DEFAULTS: Record<Theme, SlotColors> = {
  alice: make('neutral', 'dark', 'additional-11', 'additional-04', 'additional-02'),
  bob: make('neutral', 'dark', 'additional-11', 'primary', 'additional-01'),
  eve: make('dark', 'additional-04', 'additional-10', 'additional-04', 'additional-02'),
  mallory: make('dark', 'primary', 'additional-08', 'primary', 'additional-01'),
}

export type ThemeOverrides = Record<string, Record<string, string>>

let overrides: ThemeOverrides = {}
export function setThemeOverrides(o: ThemeOverrides | undefined): void { overrides = o ?? {} }
export function getThemeOverrides(): ThemeOverrides { return overrides }

// Defaults with the admin's choices on top (unknown ids are ignored).
export function resolveColors(theme: Theme, over: Record<string, string> | undefined = overrides[theme]): SlotColors {
  const out = { ...DEFAULTS[theme] }
  for (const k of Object.keys(out) as SlotKey[]) {
    const id = over?.[k]
    if (id && PALETTE.some(c => c.id === id)) out[k] = id
  }
  return out
}

// The CSS custom properties for a set of slot colours.
export function cssVars(c: SlotColors): Record<string, string> {
  const h = (k: SlotKey): string => hexOf(c[k])
  return {
    '--theme-bg': h('pageBg'),
    '--theme-fg': h('text'),
    '--bg-page': h('pageBg'),
    '--bg-elements': h('pageBg'),
    '--border': h('border'),
    '--text': h('text'),
    '--dim': h('textFaint'),
    '--accent': h('btnPrimaryBg'),
    '--on-accent': h('btnPrimaryFg'),
    '--primary': h('btnSecondaryBg'),
    '--btn-primary-bg': h('btnPrimaryBg'),
    '--btn-primary-fg': h('btnPrimaryFg'),
    '--btn-secondary-bg': h('btnSecondaryBg'),
    '--btn-secondary-fg': h('btnSecondaryFg'),
    '--title-color': h('title'),
    '--subtitle-color': h('subtitle'),
    '--tab-active-bg': h('tabActiveBg'),
    '--tab-active-fg': h('tabActiveFg'),
    '--tab-inactive-fg': h('tabInactiveFg'),
    '--ribbon-bg': h('ribbonBg'),
    '--ribbon-fg': h('ribbonFg'),
    '--section-bg': h('sectionBg'),
    '--section-fg': h('sectionFg'),
    '--subsection-color': h('subsection'),
    '--slider-fg': h('sliderFg'),
    '--slider-bg': `color-mix(in srgb, ${h('sliderFg')} 50%, transparent)`,
  }
}

// Writes the colours of `theme` into a <style> after the theme stylesheet.
export function applyThemeColors(theme: Theme): void {
  let style = document.getElementById('theme-colors') as HTMLStyleElement | null
  if (!style) {
    style = document.createElement('style')
    style.id = 'theme-colors'
    document.head.appendChild(style)
  }
  const body = Object.entries(cssVars(resolveColors(theme))).map(([k, v]) => `${k}:${v}`).join(';')
  style.textContent = `:root{${body}}`
}
