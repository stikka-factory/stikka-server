import { generateBarcodeCanvas } from './editor'
import { state } from './app-state'
import { schedulePreview } from './preview'
import { buildFontPicker } from './text-overlay'
import { el, slider, resetSlider, toggle, select, section, btn } from './dom-helpers'

export function buildBarcodeControls(): HTMLElement {
  const dataInput = el('input', { type: 'text', class: 'text-input', placeholder: 'Barcode data…' })
  ;(dataInput as HTMLInputElement).value = state.barcodeData
  dataInput.addEventListener('input', () => { state.barcodeData = (dataInput as HTMLInputElement).value })

  const generateBtn = btn('Generate Barcode', 'btn btn-primary', () => {
    const data = state.barcodeData.trim()
    if (!data) { alert('Enter barcode data first.'); return }
    try {
      state.barcodeCanvas = generateBarcodeCanvas(data, state.barcodeType)
      schedulePreview()
    } catch (e) {
      alert('Barcode error: ' + e)
    }
  })

  const clearBtn = btn('Clear Barcode', 'btn btn-outline', () => { state.barcodeCanvas = null; schedulePreview() })

  const fontPicker = buildFontPicker(state.fontName, name => {
    state.fontName = name
    schedulePreview()
  })

  // Wrapped in a row so it is inset like the button rows (a direct child of
  // the section would sit flush against its border).
  return section('Barcode',
    el('div', {}, dataInput),
    select('Type', ['QR', 'Code128', 'Aztec', 'DataMatrix'] as const, state.barcodeType, v => { state.barcodeType = v }),
    slider('Size', 1, 10, 1, state.barcodeSize, v => { state.barcodeSize = v }),
    el('div', { class: 'select-row' }, el('label', {}, 'Label Font'), fontPicker),
    el('div', { class: 'toggle-row' },
      toggle('Barcode Label', state.barcodeLabel, v => { state.barcodeLabel = v; schedulePreview() }),
    ),
    ...(() => {
      const xOff = slider('X-Offset', -500, 500, 1, state.barcodeOffsetX, v => { state.barcodeOffsetX = v; schedulePreview() })
      const yOff = slider('Y-Offset', -500, 500, 1, state.barcodeOffsetY, v => { state.barcodeOffsetY = v; schedulePreview() })
      const hAlign = select('H-Align', ['Left', 'Center', 'Right'] as const, state.barcodeHAlign, v => {
        state.barcodeHAlign = v; state.barcodeOffsetX = 0
        resetSlider(xOff, 0); schedulePreview()
      })
      const vAlign = select('V-Align', ['Top', 'Center', 'Bottom'] as const, state.barcodeVAlign, v => {
        state.barcodeVAlign = v; state.barcodeOffsetY = 0
        resetSlider(yOff, 0); schedulePreview()
      })
      return [hAlign, vAlign, xOff, yOff] as HTMLElement[]
    })(),
    select('Rotate', ['0', '90', '180', '270'] as const, String(state.barcodeRotate) as '0', v => { state.barcodeRotate = parseInt(v); schedulePreview() }),
    el('div', { class: 'btn-row' }, generateBtn, clearBtn),
  )
}
