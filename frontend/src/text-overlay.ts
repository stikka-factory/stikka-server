import type { FontInfo, TextElement } from './types'
import { makeTextElement } from './types'
import { state } from './app-state'
import { schedulePreview } from './preview'
import { el, slider, resetSlider, toggle, select, section, btn } from './dom-helpers'

export function buildFontPicker(initial: string, onChange: (name: string) => void): HTMLElement {
  let current = initial || '(default)'

  const labelEl = el('span', { class: 'font-picker-label' })
  const listEl  = el('div',  { class: 'font-picker-list hidden' })
  const root    = el('div',  { class: 'font-picker' }, labelEl, listEl)

  // Recomputed on every open so fonts uploaded via the Admin tab
  // (which mutate state.fonts after this picker is first built) show up
  // without needing to rebuild the whole panel.
  function getFonts(): FontInfo[] {
    const fonts = [{ name: '(default)', path: '' }, ...state.fonts]
    if (!fonts.some(f => f.name === '5x5Tami')) {
      fonts.push({ name: '5x5Tami', path: 'builtin' })
    }
    return fonts
  }

  function updateLabel(): void {
    labelEl.textContent = current
    const f = getFonts().find(f => f.name === current)
    ;(labelEl as HTMLElement).style.fontFamily = (f && f.path) ? `"${current}", sans-serif` : ''
  }

  function renderList(): void {
    listEl.innerHTML = ''
    getFonts().forEach(f => {
      const item = el('div', { class: 'font-picker-item' }, f.name)
      ;(item as HTMLElement).style.fontFamily = f.path ? `"${f.name}", sans-serif` : ''
      if (f.name === current) item.classList.add('selected')
      item.addEventListener('mousedown', e => {
        e.preventDefault()
        current = f.name
        listEl.querySelectorAll('.font-picker-item').forEach(i => i.classList.remove('selected'))
        item.classList.add('selected')
        updateLabel()
        close()
        onChange(f.name === '(default)' ? '' : f.name)
      })
      listEl.append(item)
    })
  }

  function close(): void { listEl.classList.add('hidden') }
  function open(): void  { renderList(); listEl.classList.remove('hidden'); listEl.scrollTop = 0 }

  labelEl.addEventListener('click', () => listEl.classList.contains('hidden') ? open() : close())
  document.addEventListener('click', e => { if (!root.contains(e.target as Node)) close() })

  updateLabel()
  return root
}

function textElementFields(t: TextElement, isFirst: boolean, renderList: () => void): HTMLElement {
  const fontPicker = buildFontPicker(t.fontName, name => {
    t.fontName = name
    schedulePreview()
  })

  const textArea = el('textarea', { class: 'text-input', placeholder: 'Label text…' })
  ;(textArea as HTMLTextAreaElement).rows = 3
  ;(textArea as HTMLTextAreaElement).value = t.text
  textArea.addEventListener('input', () => {
    t.text = (textArea as HTMLTextAreaElement).value
    schedulePreview()
    if (!isFirst && t.text.trim() === '') {
      state.textElements = state.textElements.filter(o => o !== t)
      renderList()
    }
  })

  return el('div', { class: 'text-element' },
    el('div', {}, textArea),
    el('div', { class: 'select-row' }, el('label', {}, 'Font'), fontPicker),
    ...(() => {
      // With Fit to width on, the size follows the label and the slider is idle.
      const size = slider('Size', 8, 200, 1, t.textSize, v => { t.textSize = v; schedulePreview() })
      const sizeInput = size.querySelector('input') as HTMLInputElement
      const setFit = (on: boolean) => {
        sizeInput.disabled = on
        size.classList.toggle('disabled', on)
      }
      setFit(Boolean(t.fitWidth))
      const fit = toggle('Fit to width', Boolean(t.fitWidth), v => { t.fitWidth = v; setFit(v); schedulePreview() })
      return [size, el('div', { class: 'toggle-row' }, fit)] as HTMLElement[]
    })(),
    ...(() => {
      const xOff = slider('X-Offset', -500, 500, 1, t.textOffsetX, v => { t.textOffsetX = v; schedulePreview() })
      const yOff = slider('Y-Offset', -500, 500, 1, t.textOffsetY, v => { t.textOffsetY = v; schedulePreview() })
      const rot = slider('Rotate', -180, 180, 15, t.rotateText, v => { t.rotateText = v; schedulePreview() })
      const hAlign = select('H-Align', ['Left', 'Center', 'Right'] as const, t.hAlign, v => {
        t.hAlign = v; t.textOffsetX = 0; t.rotateText = 0
        resetSlider(xOff, 0); resetSlider(rot, 0); schedulePreview()
      })
      const vAlign = select('V-Align', ['Top', 'Center', 'Bottom'] as const, t.vAlign, v => {
        t.vAlign = v; t.textOffsetY = 0; t.rotateText = 0
        resetSlider(yOff, 0); resetSlider(rot, 0); schedulePreview()
      })
      return [hAlign, vAlign, xOff, yOff, rot] as HTMLElement[]
    })(),
    el('div', { class: 'toggle-row' },
      toggle('Black Text', t.blackText, v => { t.blackText = v; schedulePreview() }),
      toggle('Outline', t.outline, v => { t.outline = v; schedulePreview() }),
    ),
  )
}

export function buildTextOverlaySection(): HTMLElement {
  const listEl = el('div', { class: 'text-elements-list' })

  function renderList(): void {
    listEl.innerHTML = ''
    state.textElements.forEach((t, i) => listEl.append(textElementFields(t, i === 0, renderList)))
  }
  renderList()

  const addBtn = btn('Add Text', 'btn btn-outline', () => {
    state.textElements.push(makeTextElement(state.fontName))
    renderList()
  })

  return section('Text Overlay', listEl, el('div', {}, addBtn))
}
