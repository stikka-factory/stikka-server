// Stands in for src/api.ts in the single-file build: the same functions, but
// the only printer is the one on USB and nothing talks to a stikka-server.

import type { PrinterInfo, ImageSourceKind } from '../src/types'
import { driver } from '#driver'
import { send, connectedDevice, watchPrinter } from './usb'
import { label } from './settings'
import { countPrint } from './stats'

export { fetchRandomImage, previewZPL } from './remote'

const listeners = new Set<(printers: PrinterInfo[]) => void>()

// Always one entry, so labels can be designed and downloaded without a printer.
export const currentPrinters = (): PrinterInfo[] => [driver.printer()]

export function printersChanged(): void {
  const printers = currentPrinters()
  for (const listener of listeners) listener(printers)
}

export const startPrinter = (changed: () => void): Promise<void> =>
  watchPrinter(driver.usb, () => driver.opened(), changed)

export function subscribePrinters(listener: (printers: PrinterInfo[]) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export async function printImage(_index: number, dataURL: string): Promise<void> {
  await driver.printImage(dataURL, Math.max(1, Math.floor(label.copies) || 1))
}

export async function sendRawZPL(_index: number, zpl: string): Promise<void> {
  await send(zpl + '\n')
}

export async function recordPrint(kind: ImageSourceKind, _index?: number): Promise<void> {
  countPrint(kind)
}

export const getConnectionState = (): { connected: boolean; lastError: string | null } =>
  ({ connected: !!connectedDevice(), lastError: null })
export const getConnectionLabel = (): string => 'the USB printer'
export const getPrinterMetaByIndex = (_index: number) =>
  ({ online: true, busy: false, lastError: null, roll: 'ok' as const })
export const getSourceRepoURL = (): string => 'https://github.com/stikka-factory/stikka-server'
