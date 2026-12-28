// Brother QL printers: the loaded roll is read from the printer, so there is
// nothing to set. Status blocks and error bits are from Brother's "Raster
// Command Reference"; the raster itself is stikka-server's (zpl-image.ts).

import type { Driver } from '../driver'
import type { PrinterInfo } from '../../src/types'
import { imageDataURLToQLRasterBase64, qlMedia } from '../../src/zpl-image'
import { el } from '../../src/dom-helpers'
import { send, receive, connectedDevice } from '../usb'

const BROTHER_VENDOR = 0x04f9
const NATIVE_DPI = 300
const ROLL_KEY = 'stikka.standalone.qlroll'
const POLL_MS = 3000

// length 0 = continuous tape.
interface Roll { width: number; length: number }
interface Status { type: number; errors: string[]; roll: Roll | null }

const ERRORS: Array<[byte: number, bit: number, text: string]> = [
  [8, 0, 'no roll'], [8, 1, 'end of the roll'], [8, 2, 'cutter jam'], [8, 4, 'printer is busy'],
  [8, 7, 'fan error'], [9, 0, 'wrong roll'], [9, 2, 'transmission error'], [9, 4, 'cover is open'],
  [9, 6, 'labels cannot be fed'], [9, 7, 'system error'],
]

// The last roll seen, so the page is the right size before the printer answers.
let roll: Roll = { width: 62, length: 0 }
try { Object.assign(roll, JSON.parse(localStorage.getItem(ROLL_KEY) ?? '{}')) } catch { /* keep the default */ }
let state = '' // what is wrong with the printer, '' = nothing

const model = (): string => connectedDevice()?.productName ?? ''
// The wide QL-10xx/11xx heads; the two-colour capable QL-8xx need a longer reset.
const printheadPx = (): number => /QL-1[01]\d\d/.test(model()) ? 1296 : 720
const invalidateBytes = (): number => /QL-8\d\d/.test(model()) ? 400 : 200

// Status polls and print jobs share the two endpoints: one at a time.
let queue: Promise<unknown> = Promise.resolve()
function exclusive<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(job, job)
  queue = next.catch(() => {})
  return next
}

// The next 32-byte status block, or null if none arrives in time.
async function readStatus(timeoutMs: number): Promise<Status | null> {
  const buffer: number[] = []
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const bytes = await receive(end - Date.now())
    if (!bytes) break
    if (!bytes.length) { await new Promise(r => setTimeout(r, 20)); continue }
    buffer.push(...bytes)
    while (buffer.length && buffer[0] !== 0x80) buffer.shift()
    if (buffer.length < 32) continue
    const s = buffer.splice(0, 32)
    const dieCut = (s[11] === 0x0b || s[11] === 0x4b) && s[17] > 0
    return {
      type: s[18],
      errors: ERRORS.filter(([byte, bit]) => s[byte] & (1 << bit)).map(e => e[2]),
      roll: s[10] && s[11] ? { width: s[10], length: dieCut ? s[17] : 0 } : null,
    }
  }
  return null
}

// Takes over what the printer reports. True if anything changed.
function take(status: Status): boolean {
  const before = JSON.stringify([roll, state])
  state = status.errors.join(', ') || (status.roll ? '' : 'no roll')
  if (status.roll) {
    roll = status.roll
    try { localStorage.setItem(ROLL_KEY, JSON.stringify(roll)) } catch { /* private mode */ }
  }
  return before !== JSON.stringify([roll, state])
}

async function requestStatus(): Promise<boolean> {
  // Reset whatever half-sent job there may be, then ESC @, ESC i S.
  const request = new Uint8Array(invalidateBytes() + 5)
  request.set([0x1b, 0x40, 0x1b, 0x69, 0x53], invalidateBytes())
  await send(request)
  const status = await readStatus(1500)
  if (status) return take(status)
  const changed = state !== 'no answer'
  state = 'no answer'
  return changed
}

// Round die-cut labels: d12, d24, d58.
const isRound = (r: Roll): boolean => r.width === r.length && [12, 24, 58].includes(r.width)
const rollName = (r: Roll): string =>
  r.length === 0 ? `${r.width} mm endless` : isRound(r) ? `ø${r.width} mm round` : `${r.width} × ${r.length} mm`

// The app draws at exactly the dots that get printed, so the label it sees is
// the roll's printable area, a little smaller than the roll.
function printer(): PrinterInfo {
  const media = qlMedia(roll.width, roll.length, printheadPx())
  const mm = (dots: number): number => Math.round((dots / NATIVE_DPI) * 2540) / 100
  return {
    index: 0,
    nodeId: 'usb',
    name: model() || 'No printer connected',
    serial: '',
    details: '',
    type: 'ql',
    dpi: NATIVE_DPI,
    label: {
      width: media ? mm(media.widthPx) : roll.width,
      length: roll.length === 0 ? 0 : media ? mm(media.lengthPx) : roll.length,
      isRound: isRound(roll),
      verticalOffset: 0,
      cut: true,
    },
    zplCompressionSupported: false,
    qlPrintheadPx: printheadPx(), qlInvalidateBytes: invalidateBytes(), qlAutoCut: true, qlFeedMarginDots: 35, qlRightMarginDots: 0,
    seikoMaxDots: 576, seikoDensity: 0, seikoSpeed: 2,
  }
}

export const driver: Driver = {
  usb: { vendorId: BROTHER_VENDOR, filters: [{ vendorId: BROTHER_VENDOR, classCode: 7 }] },
  zplTab: false,

  async opened() {
    state = ''
    await exclusive(requestStatus)
  },

  printer,

  printImage(dataURL, copies) {
    return exclusive(async () => {
      if (!connectedDevice()) throw new Error('No printer connected')
      // A changed roll would make the picture the wrong size: stop and redraw.
      const before = JSON.stringify(roll)
      await requestStatus()
      if (state) throw new Error(`Printer: ${state}`)
      if (JSON.stringify(roll) !== before) {
        window.dispatchEvent(new Event('stikka-printer'))
        throw new Error(`The roll changed to ${rollName(roll)}. Check the preview and print again.`)
      }
      const base64 = await imageDataURLToQLRasterBase64(dataURL, {
        printheadPx: printheadPx(),
        invalidateBytes: invalidateBytes(),
        autoCut: true,
        feedMarginDots: roll.length === 0 ? 35 : 0,
        rightMarginDots: 0,
        labelWidthMm: roll.width,
        labelLengthMm: roll.length,
      })
      const job = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
      for (let copy = 0; copy < copies; copy++) {
        await send(job)
        // The printer reports its phases, then "printing completed" (1).
        for (;;) {
          const status = await readStatus(20000)
          if (!status) throw new Error('The printer did not confirm the print')
          if (status.errors.length || status.type === 0x02) {
            take(status)
            window.dispatchEvent(new Event('stikka-printer'))
            throw new Error(`Printer: ${status.errors.join(', ') || 'error'}`)
          }
          if (status.type === 0x01) break
        }
      }
    })
  },

  bar(changed) {
    const info = el('div', { class: 'bar-info' })
    const refresh = (): void => {
      const name = model()
      info.textContent = name ? `${name} · ${rollName(roll)}${state ? ` · ${state}` : ''}` : 'No printer connected'
      info.classList.toggle('bar-info-error', !!name && !!state)
    }
    window.addEventListener('stikka-printer', changed)
    // Notices a swapped roll or an open cover without being asked.
    let polling = false
    window.setInterval(() => {
      if (polling || document.hidden || !connectedDevice()) return
      polling = true
      exclusive(requestStatus)
        .then(different => { if (different) changed() })
        .catch(console.warn)
        .finally(() => { polling = false })
    }, POLL_MS)
    return { fields: [info], refresh }
  },

  howTo: [
    'Press <b>Connect printer</b> and pick the printer. The loaded roll is read from it.',
    'If the printer has an <b>Editor Lite</b> light, turn it off first. Black-and-red rolls are not supported.',
  ],
}
