// QZ Tray's connector (qz-tray.js, vendored at frontend/public/qz-tray.js and
// loaded as a plain <script> in index.html -- it assigns this global itself,
// there's no npm/ESM import). Only the subset qz-printer.ts actually calls.

interface QzPrintData {
  type: 'raw'
  format: 'command'
  flavor: 'plain' | 'base64'
  data: string
}

interface QzConfig {
  // Opaque -- built by qz.configs.create() and only ever passed back into qz.print().
}

declare const qz: {
  websocket: {
    isActive(): boolean
    connect(options?: Record<string, unknown>): Promise<void>
  }
  printers: {
    find(query?: string): Promise<string[]>
  }
  configs: {
    create(printer: string): QzConfig
  }
  print(config: QzConfig, data: QzPrintData[]): Promise<void>
}
