// Printing straight to a printer plugged into this browser's machine, over
// the Web Serial API -- label printers (Zebra/ZPL, Brother QL, Seiko SLP)
// all show up as a virtual COM port over USB, so this skips WebUSB's fight
// with OS printer-class drivers. Chrome/Edge only; requires HTTPS, same as
// the rest of this app.
//
// Most of these printers ignore the baud rate entirely (the USB side is a
// digital pass-through) -- 9600 is just a conventional default to open with.
const BAUD_RATE = 9600

export function isSerialSupported(): boolean {
  return 'serial' in navigator
}

export async function requestSerialPort(): Promise<SerialPort> {
  if (!navigator.serial) throw new Error('Web Serial is not supported in this browser')
  const port = await navigator.serial.requestPort()
  await port.open({ baudRate: BAUD_RATE })
  return port
}

export async function closeSerialPort(port: SerialPort): Promise<void> {
  await port.close()
}

export async function writeSerialBytes(port: SerialPort, data: Uint8Array): Promise<void> {
  if (!port.writable) throw new Error('Serial port is not open for writing')
  const writer = port.writable.getWriter()
  try {
    await writer.write(data)
  } finally {
    writer.releaseLock()
  }
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}
