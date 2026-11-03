import type { FontInfo } from './types'
import * as api from './mqtt-api'
import { loadFont } from './editor'
import { saveCustomFont } from './static-config'
import { state } from './app-state'
import { el, section } from './dom-helpers'

// Font upload — not password-gated; any visitor can add a font for use in
// the Text Overlay picker. Uploads are shared globally via Supabase Storage
// + a fonts table (see publishFont() in mqtt-api.ts), not just kept in this
// browser.
export function buildFontsTab(): HTMLElement {
  const root = el('div', { class: 'tab-content' })
  const statusEl = el('div', { class: 'status-msg hidden' })

  const showStatus = (msg: string, ok: boolean): void => {
    statusEl.textContent = msg
    statusEl.className = 'status-msg ' + (ok ? 'status-ok' : 'status-err')
    statusEl.classList.remove('hidden')
  }

  const fontFileInput = el('input', { type: 'file', accept: '.ttf,.otf,.woff,.woff2', class: 'hidden', id: 'font-upload-input' })
  fontFileInput.addEventListener('change', () => {
    const f = (fontFileInput as HTMLInputElement).files?.[0]
    if (f) void handleFontUpload(f)
    ;(fontFileInput as HTMLInputElement).value = ''
  })
  const fontUploadZone = el('label', { for: 'font-upload-input', class: 'upload-zone' },
    fontFileInput,
    el('span', {}, 'Click or drop a .ttf / .otf / .woff / .woff2 font'),
  )
  fontUploadZone.addEventListener('dragover', e => { e.preventDefault(); fontUploadZone.classList.add('drag-over') })
  fontUploadZone.addEventListener('dragleave', () => fontUploadZone.classList.remove('drag-over'))
  fontUploadZone.addEventListener('drop', e => {
    e.preventDefault()
    fontUploadZone.classList.remove('drag-over')
    const f = (e as DragEvent).dataTransfer?.files[0]
    if (f) void handleFontUpload(f)
  })

  async function handleFontUpload(file: File): Promise<void> {
    const name = file.name.replace(/\.[^.]+$/, '').trim()
    if (!name) { showStatus('Font upload failed: could not determine a font name.', false); return }
    try {
      // Load a local data: URL immediately so the font is usable in this
      // browser right away, without waiting on the Supabase round trip.
      const dataURL = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result as string)
        reader.onerror = () => reject(reader.error ?? new Error('Could not read file.'))
        reader.readAsDataURL(file)
      })
      const localFont: FontInfo = { name, path: dataURL }
      await loadFont(localFont)
      state.fonts = [...state.fonts.filter(f => f.name !== name), localFont]

      try {
        const sharedFont = await api.publishFont(name, file)
        state.fonts = [...state.fonts.filter(f => f.name !== name), sharedFont]
        saveCustomFont(sharedFont)
        showStatus(`Font "${name}" uploaded and shared. Pick it from the Font dropdown on the Label tab.`, true)
      } catch (e) {
        // Still usable locally (loaded above + cached), just not shared to other browsers yet.
        saveCustomFont(localFont)
        showStatus(`Font "${name}" uploaded locally, but could not be shared (Supabase: ${e instanceof Error ? e.message : String(e)}).`, false)
      }
    } catch (e) {
      showStatus('Font upload failed: ' + (e instanceof Error ? e.message : String(e)), false)
    }
  }

  root.append(section('Fonts', fontUploadZone), statusEl)
  return root
}
