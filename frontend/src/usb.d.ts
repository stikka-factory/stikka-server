// WebUSB -- not part of TypeScript's bundled DOM lib. Only the subset
// usb-printer.ts actually uses: enough to open a device, claim whichever
// interface has a bulk OUT endpoint, and write to it.

interface USBEndpoint {
  readonly endpointNumber: number
  readonly direction: 'in' | 'out'
}

interface USBAlternateInterface {
  readonly interfaceClass: number
  readonly endpoints: USBEndpoint[]
}

interface USBInterface {
  readonly interfaceNumber: number
  readonly alternates: USBAlternateInterface[]
}

interface USBConfiguration {
  readonly interfaces: USBInterface[]
}

interface USBOutTransferResult {
  readonly status: 'ok' | 'stall' | 'babble'
}

interface USBDevice {
  readonly configuration: USBConfiguration | null
  readonly vendorId: number
  readonly productId: number
  readonly productName?: string
  open(): Promise<void>
  close(): Promise<void>
  selectConfiguration(configurationValue: number): Promise<void>
  claimInterface(interfaceNumber: number): Promise<void>
  transferOut(endpointNumber: number, data: Uint8Array): Promise<USBOutTransferResult>
}

interface USBDeviceFilter {
  vendorId?: number
  productId?: number
}

interface USBDeviceRequestOptions {
  filters: USBDeviceFilter[]
}

interface USB extends EventTarget {
  requestDevice(options: USBDeviceRequestOptions): Promise<USBDevice>
  getDevices(): Promise<USBDevice[]>
}

interface Navigator {
  readonly usb?: USB
}
