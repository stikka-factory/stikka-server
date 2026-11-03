// Printing straight to a printer plugged into this browser's machine, over
// WebUSB -- for printers that show up as a plain USB device rather than a
// virtual COM port (see serial-printer.ts for that case; try that one
// first since it needs no vendor ID and no interface-claiming dance).
// Chrome/Edge only; requires HTTPS, same as the rest of this app.

// Vendor IDs of the printer brands this app already knows how to talk to,
// used as a sane default filter so requestDevice() has something to match
// without the visitor needing to know their printer's USB IDs. WebUSB
// requires at least one filter -- an empty list matches nothing.
const KNOWN_VENDOR_IDS: Record<string, number> = {
  zpl: 0x0a5f, // Zebra
  brother_ql: 0x04f9, // Brother
  seiko_slp: 0x0481, // Seiko Instruments
}

export function defaultUsbVendorId(printerType: string): number | undefined {
  return KNOWN_VENDOR_IDS[printerType]
}

export function isUsbSupported(): boolean {
  return 'usb' in navigator
}

export interface UsbPrinterHandle {
  device: USBDevice
  endpointNumber: number
}

// Printer-class USB devices advertise interfaceClass 7; prefer that one if
// present, but fall back to the first interface with a bulk OUT endpoint
// at all, since vendor-specific (non-standard-printer-class) firmware is
// common on cheaper label printers.
function findOutEndpoint(config: USBConfiguration): { interfaceNumber: number; endpointNumber: number } {
  let fallback: { interfaceNumber: number; endpointNumber: number } | null = null
  for (const iface of config.interfaces) {
    for (const alt of iface.alternates) {
      const out = alt.endpoints.find(e => e.direction === 'out')
      if (!out) continue
      const candidate = { interfaceNumber: iface.interfaceNumber, endpointNumber: out.endpointNumber }
      if (alt.interfaceClass === 7) return candidate
      fallback ??= candidate
    }
  }
  if (!fallback) throw new Error('This USB device has no OUT endpoint to print to')
  return fallback
}

export async function requestUsbPrinter(vendorId?: number): Promise<UsbPrinterHandle> {
  if (!navigator.usb) throw new Error('WebUSB is not supported in this browser')
  const filters = vendorId !== undefined
    ? [{ vendorId }]
    : Object.values(KNOWN_VENDOR_IDS).map(v => ({ vendorId: v }))
  const device = await navigator.usb.requestDevice({ filters })
  await device.open()
  if (!device.configuration) await device.selectConfiguration(1)
  const { interfaceNumber, endpointNumber } = findOutEndpoint(device.configuration!)
  await device.claimInterface(interfaceNumber)
  return { device, endpointNumber }
}

export async function closeUsbPrinter(handle: UsbPrinterHandle): Promise<void> {
  await handle.device.close()
}

export async function writeUsbBytes(handle: UsbPrinterHandle, data: Uint8Array): Promise<void> {
  const result = await handle.device.transferOut(handle.endpointNumber, data)
  if (result.status !== 'ok') throw new Error(`USB transfer failed: ${result.status}`)
}
