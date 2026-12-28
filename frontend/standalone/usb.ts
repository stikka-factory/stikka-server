// One printer on USB, driven with WebUSB. The driver says which devices are
// its printers and what to ask a printer once it is open.

const PRINTER_CLASS = 7

export interface UsbMatch {
  vendorId: number
  // Offered in the browser's device dialog.
  filters: Array<{ vendorId?: number; classCode?: number }>
  // Claim the vendor's bulk interface even if it isn't declared a printer.
  anyInterface?: boolean
}

interface Open { device: any; iface: number; epOut: number; epIn?: number; reading?: Promise<any> }

let printer: Open | null = null
let match: UsbMatch
let onOpen: () => Promise<void> = async () => {}
let onChange: () => void = () => {}

export const usbSupported = (): boolean => 'usb' in navigator
const usb = (): any => (navigator as any).usb

export const connectedDevice = (): { productName: string } | null =>
  printer ? { productName: printer.device.productName || 'USB printer' } : null

const hasPrinterClass = (device: any): boolean => device.configurations.some((c: any) =>
  c.interfaces.some((i: any) => i.alternates.some((a: any) => a.interfaceClass === PRINTER_CLASS)))

const isOurs = (device: any): boolean => match.filters.some(f =>
  (f.vendorId === undefined || f.vendorId === device.vendorId) &&
  (f.classCode === undefined || hasPrinterClass(device)))

async function open(device: any): Promise<Open> {
  await device.open()
  if (!device.configuration) await device.selectConfiguration(1)
  for (const i of device.configuration.interfaces) {
    for (const a of i.alternates) {
      const vendorOk = match.anyInterface && device.vendorId === match.vendorId
      if (a.interfaceClass !== PRINTER_CLASS && !vendorOk) continue
      const out = a.endpoints.find((e: any) => e.type === 'bulk' && e.direction === 'out')
      if (!out) continue
      await device.claimInterface(i.interfaceNumber)
      if (a.alternateSetting) await device.selectAlternateInterface(i.interfaceNumber, a.alternateSetting)
      const inn = a.endpoints.find((e: any) => e.type === 'bulk' && e.direction === 'in')
      return { device, iface: i.interfaceNumber, epOut: out.endpointNumber, epIn: inn?.endpointNumber }
    }
  }
  throw new Error('This USB device has no printer interface')
}

export async function send(data: string | Uint8Array): Promise<void> {
  if (!printer) throw new Error('No printer connected')
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  const result = await printer.device.transferOut(printer.epOut, bytes)
  if (result.status !== 'ok') throw new Error(`USB transfer failed: ${result.status}`)
}

// The next bytes from the printer, or null if none arrive in time. WebUSB
// cannot cancel a read, so one that timed out stays pending and is picked up
// by the next call.
export async function receive(timeoutMs: number): Promise<Uint8Array | null> {
  const p = printer
  if (!p || p.epIn === undefined) return null
  p.reading ??= p.device.transferIn(p.epIn, 512)
  let timer = 0
  const timeout = new Promise<null>(resolve => { timer = window.setTimeout(resolve, timeoutMs, null) })
  try {
    const result: any = await Promise.race([p.reading, timeout])
    if (!result) return null
    p.reading = undefined
    return new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength)
  } catch (e) {
    p.reading = undefined
    throw e
  } finally {
    clearTimeout(timer)
  }
}

async function connect(device: any): Promise<void> {
  try {
    printer = await open(device)
    await onOpen()
  } catch (e) {
    printer = null
    throw e
  } finally {
    onChange()
  }
}

export async function choosePrinter(): Promise<void> {
  let device: any
  try {
    device = await usb().requestDevice({ filters: match.filters })
  } catch (e) {
    if ((e as Error).name === 'NotFoundError') return // dialog cancelled
    throw e
  }
  if (printer) await printer.device.close()
  printer = null
  await connect(device)
}

// Follows plugging and unplugging, and reconnects to a printer allowed earlier.
export async function watchPrinter(wanted: UsbMatch, opened: () => Promise<void>, changed: () => void): Promise<void> {
  match = wanted
  onOpen = opened
  onChange = changed
  if (!usbSupported()) return
  usb().addEventListener('disconnect', (e: any) => {
    if (e.device !== printer?.device) return
    printer = null
    onChange()
  })
  usb().addEventListener('connect', (e: any) => {
    if (!printer && isOurs(e.device)) connect(e.device).catch(console.warn)
  })
  const known = (await usb().getDevices()).find(isOurs)
  if (known) await connect(known).catch(console.warn)
}
