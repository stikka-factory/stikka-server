// ZPL printers: the resolution is read from the printer, the label size is
// entered by hand.

import type { Driver } from '../driver'
import type { PrinterInfo } from '../../src/types'
import { imageDataURLToZPL } from '../../src/zpl-image'
import { el, toggle } from '../../src/dom-helpers'
import { send, receive, connectedDevice } from '../usb'
import { label, saveLabel } from '../settings'

const ZEBRA_VENDOR = 0x0a5f

let dpi: number | null = null

// ~HI answers <STX>model,firmware,dots-per-mm,memory<ETX>.
async function readDpi(): Promise<number | null> {
  await send('~HI\n')
  let reply = ''
  const end = Date.now() + 1500
  while (!reply.includes('\x03') && Date.now() < end) {
    const bytes = await receive(end - Date.now())
    if (!bytes) break
    reply += new TextDecoder().decode(bytes)
  }
  const dpmm = Number(reply.split(',')[2]?.trim())
  return ({ 6: 152, 8: 203, 12: 300, 24: 600 } as Record<number, number>)[dpmm] ?? null
}

const knownDpi = (): number | null => connectedDevice() ? dpi : null

function printer(): PrinterInfo {
  return {
    index: 0,
    nodeId: 'usb',
    name: connectedDevice()?.productName ?? 'No printer connected',
    serial: '',
    details: '',
    type: 'zpl',
    dpi: knownDpi() ?? label.dpi,
    label: { width: label.width, length: label.length, isRound: label.round, verticalOffset: 0, cut: false },
    zplCompressionSupported: false,
    qlPrintheadPx: 720, qlInvalidateBytes: 200, qlAutoCut: true, qlFeedMarginDots: 35, qlRightMarginDots: 0,
    seikoMaxDots: 576, seikoDensity: 0, seikoSpeed: 2,
  }
}

export const driver: Driver = {
  usb: { vendorId: ZEBRA_VENDOR, filters: [{ vendorId: ZEBRA_VENDOR }, { classCode: 7 }], anyInterface: true },
  zplTab: true,

  async opened() {
    dpi = null
    dpi = await readDpi()
  },

  printer,

  async printImage(dataURL, copies) {
    const p = printer()
    const zpl = await imageDataURLToZPL(dataURL, p.dpi, p.label.width, p.label.length)
    // The printer keeps the last print width it was given and cuts off
    // anything wider, so every picture states its own.
    const width = Math.round((p.label.width / 25.4) * p.dpi)
    await send(zpl
      .replace(/^\^XA/, `^XA\n^PW${width}`)
      .replace(/\^XZ$/, `^PQ${copies}\n^XZ`) + '\n')
  },

  bar(changed) {
    function size(title: string, key: 'width' | 'length', min: number, max: number): HTMLElement {
      const input = el('input', { type: 'number', class: 'text-input', min: String(min), max: String(max), step: '0.5', value: String(label[key]) })
      input.addEventListener('change', () => {
        const v = Number(input.value)
        if (input.value === '' || !(v >= min && v <= max)) { input.value = String(label[key]); return }
        label[key] = v
        saveLabel()
        changed()
      })
      return el('label', { class: 'bar-field' }, title, input)
    }

    // The resolution choice, only while the printer hasn't told us its own.
    const select = el('select', { class: 'text-input bar-select' },
      ...[203, 300, 600].map(v => new Option(`${v} dpi`, String(v))))
    select.value = String(label.dpi)
    select.addEventListener('change', () => { label.dpi = Number(select.value); saveLabel(); changed() })
    const dpiField = el('label', { class: 'bar-field' }, 'Resolution', select)

    return {
      fields: [
        size('Width mm', 'width', 5, 220),
        size('Height mm (0 = endless)', 'length', 0, 1000),
        dpiField,
        toggle('Round', label.round, v => { label.round = v; saveLabel(); changed() }),
      ],
      refresh: () => { dpiField.classList.toggle('hidden', !!knownDpi()) },
    }
  },

  howTo: [
    'Press <b>Connect printer</b> and pick the printer. The resolution is read from it.',
    'Enter the label width and height in mm. Height 0 means endless media.',
  ],
}
