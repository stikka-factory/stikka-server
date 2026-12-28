// The fonts the pickers offer: the ones built into the page, the ones added on
// the Fonts tab (kept in this browser) and the ones installed on the computer.

import type { FontInfo } from '../src/types'
import { state } from '../src/app-state'
import { loadCustomFonts } from '../src/static-config'
import hackRegular from '../public/fonts/Hack-Regular.ttf?url'
import hackBold from '../public/fonts/Hack-Bold.ttf?url'
import hackItalic from '../public/fonts/Hack-Italic.ttf?url'
import hackBoldItalic from '../public/fonts/Hack-BoldItalic.ttf?url'
import jersey from '../public/fonts/jersey-10-latin-400-normal.ttf?url'

export const BUILT_IN: FontInfo[] = [
  { name: 'Hack-Bold', path: hackBold },
  { name: 'Hack-BoldItalic', path: hackBoldItalic },
  { name: 'Hack-Italic', path: hackItalic },
  { name: 'Hack-Regular', path: hackRegular },
  { name: 'jersey-10-latin-400-normal', path: jersey },
]

export const startFonts = (): FontInfo[] => [...BUILT_IN, ...loadCustomFonts()]

export const fontsSupported = (): boolean => 'queryLocalFonts' in window

// Adds every installed face under its full name ("Helvetica Bold"). The faces
// are only declared here; the browser loads one when something uses it.
export async function loadInstalledFonts(): Promise<number> {
  const list: Array<{ fullName: string; postscriptName: string }> = await (window as any).queryLocalFonts()
  if (!list.length) throw new Error('No fonts returned (was permission denied?)')
  const known = new Set(state.fonts.map(f => f.name))
  const added: FontInfo[] = []
  for (const f of list) {
    const name = f.fullName.replace(/["'\\]/g, '')
    if (known.has(name)) continue
    known.add(name)
    document.fonts.add(new FontFace(name, `local("${f.postscriptName}"), local("${f.fullName}")`))
    added.push({ name, path: `local:${f.postscriptName}` })
  }
  added.sort((a, b) => a.name.localeCompare(b.name))
  state.fonts = [...state.fonts, ...added]
  // The Nametag tab's font list is filled once; add the new fonts to it.
  const nametag = document.querySelector('#tab-nametag .select-row select')
  nametag?.append(...added.map(f => new Option(f.name, f.name)))
  return added.length
}

// With every installed face in the list, the app's font picker needs a search
// box. It rebuilds its list on each opening, so the box is added each time.
export function addFontSearch(): void {
  new MutationObserver(records => {
    for (const record of records) {
      const list = record.target as HTMLElement
      if (!list.classList?.contains('font-picker-list') || list.querySelector('.font-search')) continue
      if (!list.querySelector('.font-picker-item')) continue
      const search = document.createElement('input')
      search.type = 'search'
      search.className = 'text-input font-search'
      search.placeholder = 'Search fonts…'
      search.addEventListener('input', () => {
        const words = search.value.toLowerCase().split(/\s+/)
        for (const item of list.querySelectorAll('.font-picker-item')) {
          const name = item.textContent!.toLowerCase()
          item.classList.toggle('hidden', !words.every(w => name.includes(w)))
        }
      })
      list.prepend(search)
      search.focus()
    }
  }).observe(document.body, { childList: true, subtree: true })
}
