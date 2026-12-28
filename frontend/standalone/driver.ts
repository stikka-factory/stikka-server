// What one build of the page needs to know about its kind of printer. The
// build picks printers/zpl.ts or printers/ql.ts as '#driver'.

import type { PrinterInfo } from '../src/types'
import type { UsbMatch } from './usb'

export interface Driver {
  usb: UsbMatch
  // The ZPL tab (templates sent as they are).
  zplTab: boolean
  // Asks a freshly opened printer about itself.
  opened(): Promise<void>
  // The printer and label as the app sees them, also with nothing connected.
  printer(): PrinterInfo
  printImage(dataURL: string, copies: number): Promise<void>
  // Its controls in the bar above the app. `changed` redraws after a setting
  // or the printer changed; `refresh` in the result updates the controls.
  bar(changed: () => void): { fields: HTMLElement[]; refresh(): void }
  // HTML for the About tab's "How to print" list.
  howTo: string[]
}
