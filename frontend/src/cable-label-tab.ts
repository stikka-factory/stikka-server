import * as api from './api'
import { state } from './app-state'
import { el, btn, section } from './dom-helpers'

export function buildCableLabelTab(): HTMLElement {
  const isZplCompatible = (type: string): boolean => {
    const t = type.toLowerCase()
    return t === 'zpl' || t === 'zebra'
  }

  let zplPrinters = state.printers.filter(p => isZplCompatible(p.type))
  let selectedZPLIndex = zplPrinters.length > 0 ? zplPrinters[0].index : -1

  // Printer selector (ZPL-only)
  const printerSel = el('select', { class: 'printer-select' })
  const renderCablePrinterOptions = (): void => {
    printerSel.innerHTML = ''
    if (!zplPrinters.length) {
      printerSel.append(el('option', { value: '-1' }, '(no ZPL printers online)'))
      selectedZPLIndex = -1
      return
    }
    zplPrinters.forEach(p => {
      const shape = p.label.length > 0
        ? `${p.label.width}×${p.label.length}mm`
        : `${p.label.width}mm endless`
      const serial = p.serial ? ` · ${p.serial}` : ''
      const details = p.details ? ` (${p.details})` : ''
      const opt = el('option', { value: String(p.index) }, `${p.name}${serial}${details} · ${p.label.isRound ? 'ø' : ''}${shape}`)
      if (p.index === selectedZPLIndex) opt.setAttribute('selected', '')
      printerSel.append(opt)
    })
  }
  renderCablePrinterOptions()

  const unsubscribe = api.subscribePrinters((printers) => {
    const selectedName = zplPrinters.find(p => p.index === selectedZPLIndex)?.name ?? ''
    zplPrinters = printers.filter(p => isZplCompatible(p.type))
    const next = zplPrinters.find(p => p.name === selectedName)
    selectedZPLIndex = next ? next.index : (zplPrinters[0]?.index ?? -1)
    renderCablePrinterOptions()
  })
  window.addEventListener('beforeunload', () => unsubscribe(), { once: true })
  printerSel.addEventListener('change', () => {
    selectedZPLIndex = parseInt((printerSel as HTMLSelectElement).value)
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
  const previewImg = el('img', { class: 'zpl-inline-preview', alt: 'Cable label preview' })
  const previewWrap = el('div', { class: 'zpl-preview-wrap' },
    el('div', { class: 'zpl-preview-placeholder' }, 'Preview will appear here'),
    previewImg,
  )

  async function runPreview(): Promise<void> {
    if (selectedZPLIndex < 0) return
    try {
      const url = await api.previewZPL(selectedZPLIndex, generateZPL())
      ;(previewImg as HTMLImageElement).src = url
      previewImg.classList.remove('hidden')
      previewWrap.querySelector('.zpl-preview-placeholder')?.classList.add('hidden')
      const printer = zplPrinters.find(p => p.index === selectedZPLIndex)
      if (printer) {
        ;(previewWrap as HTMLElement).style.borderRadius = printer.label.isRound ? '50%' : '0'
        ;(previewWrap as HTMLElement).style.overflow = 'hidden'
        ;(previewImg as HTMLElement).style.maxWidth = '100%'
        ;(previewImg as HTMLElement).style.maxHeight = '100%'
        ;(previewImg as HTMLElement).style.objectFit = 'contain'
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      showStatus('Preview failed: ' + msg, false, 0)
    }
  }

  // Text inputs
  const textInput1 = el('input', { type: 'text', class: 'text-input', placeholder: 'Line 1 (max 15 chars)…', maxlength: '15' })
  const textInput2 = el('input', { type: 'text', class: 'text-input', placeholder: 'Line 2 (max 15 chars)…', maxlength: '15' })

  // Generate ZPL function
  function generateZPL(): string {
    const input1 = (textInput1 as HTMLInputElement).value || ''
    const input2 = (textInput2 as HTMLInputElement).value || ''
    // A template set through an env var is one line with "\n" escapes.
    return state.cableLabelZPLTemplate
      .replace(/\\n/g, '\n')
      .replace(/\$input1\$/g, () => input1)
      .replace(/\$input2\$/g, () => input2)
  }

  // ZPL display (read-only)
  const zplDisplay = el('textarea', { class: 'zpl-textarea', readonly: '' })
  ;(zplDisplay as HTMLTextAreaElement).spellcheck = false
  ;(zplDisplay as HTMLTextAreaElement).value = generateZPL()

  let zplStatusUpdateTimer: number | null = null

  function updateZPLDisplay(): void {
    if (zplStatusUpdateTimer !== null) clearTimeout(zplStatusUpdateTimer)
    zplStatusUpdateTimer = window.setTimeout(() => {
      ;(zplDisplay as HTMLTextAreaElement).value = generateZPL()
    }, 100)
  }

  textInput1.addEventListener('input', () => {
    updateZPLDisplay()
  })

  textInput2.addEventListener('input', () => {
    updateZPLDisplay()
  })

  const previewBtn = btn('Preview', 'btn btn-outline btn-large', () => { void runPreview() })
  const sendBtn = btn('Send to Printer', 'btn btn-primary btn-large', async () => {
    if (selectedZPLIndex < 0) { showStatus('No ZPL printer available.', false); return }
    const input1 = (textInput1 as HTMLInputElement).value.trim()
    const input2 = (textInput2 as HTMLInputElement).value.trim()
    if (!input1 && !input2) { showStatus('Enter at least one line of text.', false); return }
    sendBtn.disabled = true
    try {
      const zpl = generateZPL()
      await api.sendRawZPL(selectedZPLIndex, zpl)
      await api.recordPrint('none', selectedZPLIndex)
      showStatus('Cable label sent!', true)
    } catch (e) {
      showStatus('Send failed: ' + (e instanceof Error ? e.message : String(e)), false, 0)
    } finally {
      sendBtn.disabled = false
    }
  })

  // Trigger initial display update
  updateZPLDisplay()

  return el('div', { class: 'tab-content' },
    el('div', { class: 'zpl-toolbar' },
      printerSel,
      previewBtn,
      sendBtn,
    ),
    statusEl,
    section('Text', textInput1, textInput2),
    el('div', { class: 'zpl-editor-grid' },
      section('ZPL', zplDisplay),
      section('Preview', previewWrap),
    ),
  )
}
