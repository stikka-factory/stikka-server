import * as api from './api'
import { state } from './app-state'
import { el, btn, section } from './dom-helpers'

export function buildZPLTab(): HTMLElement {
  const isZplCompatible = (type: string): boolean => {
    const t = type.toLowerCase()
    return t === 'zpl' || t === 'zebra'
  }

  let zplPrinters = state.printers.filter(p => isZplCompatible(p.type))
  let selectedZPLIndex = zplPrinters.length > 0 ? zplPrinters[0].index : -1

  // Printer selector (ZPL-only)
  const printerSel = el('select', { class: 'printer-select' })
  const renderZPLPrinterOptions = (): void => {
    printerSel.innerHTML = ''
    if (!zplPrinters.length) {
      printerSel.append(el('option', { value: '-1' }, '(no ZPL printers configured)'))
      selectedZPLIndex = -1
      return
    }
    zplPrinters.forEach(p => {
      const shape = p.label.length > 0
        ? `${p.label.width}×${p.label.length}mm`
        : `${p.label.width}mm endless`
      const serial = p.serial ? ` · ${p.serial}` : ''
      const location = p.location ? ` (${p.location})` : ''
      const opt = el('option', { value: String(p.index) }, `${p.name}${serial}${location} · ${p.label.isRound ? 'ø' : ''}${shape}`)
      if (p.index === selectedZPLIndex) opt.setAttribute('selected', '')
      printerSel.append(opt)
    })
  }
  renderZPLPrinterOptions()

  const unsubscribe = api.subscribePrinters((printers) => {
    const selectedName = zplPrinters.find(p => p.index === selectedZPLIndex)?.name ?? ''
    zplPrinters = printers.filter(p => isZplCompatible(p.type))
    const next = zplPrinters.find(p => p.name === selectedName)
    selectedZPLIndex = next ? next.index : (zplPrinters[0]?.index ?? -1)
    renderZPLPrinterOptions()
    scheduleZPLPreview()
  })
  window.addEventListener('beforeunload', () => unsubscribe(), { once: true })
  printerSel.addEventListener('change', () => {
    selectedZPLIndex = parseInt((printerSel as HTMLSelectElement).value)
    scheduleZPLPreview()
  })

  const statusEl = el('div', { class: 'status-msg hidden' })
  let zplStatusTimer: number | null = null

  function showStatus(msg: string, ok: boolean, autoDismissMs = 3500): void {
    if (zplStatusTimer !== null) clearTimeout(zplStatusTimer)
    statusEl.textContent = msg
    statusEl.className = 'status-msg ' + (ok ? 'status-ok' : 'status-err')
    statusEl.classList.remove('hidden')
    if (autoDismissMs > 0) {
      zplStatusTimer = window.setTimeout(() => statusEl.classList.add('hidden'), autoDismissMs)
    }
  }

  // Inline preview
  const previewImg = el('img', { class: 'zpl-inline-preview', alt: 'ZPL preview' })
  const previewWrap = el('div', { class: 'zpl-preview-wrap' },
    el('div', { class: 'zpl-preview-placeholder' }, 'Preview will appear here'),
    previewImg,
  )

  let zplPreviewTimer: number | null = null
  async function runZPLPreview(): Promise<void> {
    if (selectedZPLIndex < 0) return
    try {
      const url = await api.previewZPL(selectedZPLIndex, state.rawZPL)
      ;(previewImg as HTMLImageElement).src = url
      previewImg.classList.remove('hidden')
      previewWrap.querySelector('.zpl-preview-placeholder')?.classList.add('hidden')

      // Shape the preview to match the label format
      const printer = zplPrinters.find(p => p.index === selectedZPLIndex)
      if (printer) {
        ;(previewWrap as HTMLElement).style.borderRadius = printer.label.isRound ? '50%' : '0'
        ;(previewWrap as HTMLElement).style.overflow = 'hidden'
        ;(previewImg as HTMLElement).style.width = ''
        ;(previewImg as HTMLElement).style.height = ''
        ;(previewImg as HTMLElement).style.maxWidth = '100%'
        ;(previewImg as HTMLElement).style.maxHeight = '100%'
        ;(previewImg as HTMLElement).style.objectFit = 'contain'
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      showStatus('Preview failed: ' + msg, false, 0)
    }
  }
  function scheduleZPLPreview(): void {
    if (zplPreviewTimer !== null) clearTimeout(zplPreviewTimer)
    zplPreviewTimer = window.setTimeout(runZPLPreview, 600)
  }

  const textarea = el('textarea', { class: 'zpl-textarea' })
  ;(textarea as HTMLTextAreaElement).spellcheck = false
  ;(textarea as HTMLTextAreaElement).value = state.rawZPL
  textarea.addEventListener('input', () => {
    state.rawZPL = (textarea as HTMLTextAreaElement).value
  })

  const previewBtn = btn('Preview', 'btn btn-secondary btn-large', () => { void runZPLPreview() })

  const sendBtn = btn('Send to Printer', 'btn btn-primary btn-large', async () => {
    if (selectedZPLIndex < 0) { showStatus('No ZPL printer available.', false); return }
    sendBtn.disabled = true
    try {
      await api.sendRawZPL(selectedZPLIndex, state.rawZPL)
      await api.recordPrint('none', selectedZPLIndex)
      showStatus('ZPL sent!', true)
    } catch (e) {
      showStatus('Send ZPL failed: ' + (e instanceof Error ? e.message : String(e)), false, 0)
    } finally {
      sendBtn.disabled = false
    }
  })

  return el('div', { class: 'tab-content' },
    el('div', { class: 'zpl-toolbar' },
      printerSel,
      previewBtn,
      sendBtn,
    ),
    statusEl,
    el('div', { class: 'zpl-editor-grid' },
      section('ZPL', textarea),
      section('Preview', previewWrap),
    ),
  )
}
