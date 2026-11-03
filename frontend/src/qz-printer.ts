// Printing straight to a printer plugged into this browser's machine, via
// QZ Tray (qz.io) -- a local companion app the visitor installs once. Covers
// printers that WebUSB can't reach because the OS has already bound its own
// driver to them (e.g. Windows' generic USB Printing Support driver, which
// WebUSB can never open around): QZ Tray goes through that same driver in
// raw-passthrough mode instead of trying to claim the USB interface itself,
// so normal OS printing to the device keeps working too. Cross-platform
// (Windows/macOS/Linux). Prefer serial-printer.ts when a printer exposes a
// virtual COM port -- it needs no extra install at all.
//
// qz is the global the vendored frontend/public/qz-tray.js script assigns;
// see qz.d.ts for the (partial) ambient type and index.html for the <script>
// tag that loads it.

export function isQzAvailable(): boolean {
  return typeof qz !== 'undefined'
}

export async function connectQz(): Promise<void> {
  if (!isQzAvailable()) {
    throw new Error('QZ Tray is not installed/running -- download it from https://qz.io')
  }
  if (qz.websocket.isActive()) return
  await qz.websocket.connect()
}

export async function listQzPrinters(): Promise<string[]> {
  return qz.printers.find()
}

export async function printQzRaw(printerName: string, data: string, flavor: 'plain' | 'base64'): Promise<void> {
  const config = qz.configs.create(printerName)
  await qz.print(config, [{ type: 'raw', format: 'command', flavor, data }])
}
