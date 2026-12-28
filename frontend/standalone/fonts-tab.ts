import type { FontInfo } from '../src/types'
import { state } from '../src/app-state'
import { loadFont } from '../src/editor'
import { saveCustomFont } from '../src/static-config'
import { el, section } from '../src/dom-helpers'

export function buildFontsTab(): HTMLElement {
  const statusEl = el('div', { class: 'status-msg hidden' })
  const showStatus = (msg: string, ok: boolean): void => {
    statusEl.textContent = msg
    statusEl.className = 'status-msg ' + (ok ? 'status-ok' : 'status-err')
  }

  async function add(file: File): Promise<void> {
    const name = file.name.replace(/\.[^.]+$/, '').trim()
    const path = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as string)
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(file)
    })
    const font: FontInfo = { name, path }
    await loadFont(font)
    state.fonts = [...state.fonts.filter(f => f.name !== name), font]
    try {
      saveCustomFont(font)
      showStatus(`Font "${name}" added.`, true)
    } catch {
      showStatus(`Font "${name}" added until the page is closed (too big to keep).`, false)
    }
  }

  const input = el('input', { type: 'file', accept: '.ttf,.otf,.woff,.woff2', class: 'hidden', id: 'font-upload-input' })
  input.addEventListener('change', () => {
    const f = input.files?.[0]
    input.value = ''
    if (f) void add(f)
  })
  const zone = el('label', { for: 'font-upload-input', class: 'upload-zone' },
    input, el('span', {}, 'Click or drop a .ttf / .otf / .woff / .woff2 font'))
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('drag-over') })
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'))
  zone.addEventListener('drop', e => {
    e.preventDefault()
    zone.classList.remove('drag-over')
    const f = e.dataTransfer?.files[0]
    if (f) void add(f)
  })

  return el('div', { class: 'tab-content' }, section('Fonts', zone), statusEl)
}
