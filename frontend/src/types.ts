// Shared TypeScript interfaces for Gostikka

export const DEFAULT_RAW_ZPL = '^XA\n^CFA,30\n^FO50,20\n^FDHello ZPL^FS\n^XZ'
export const DEFAULT_CABLE_LABEL_ZPL_TEMPLATE = '^XA\n^FO35,365^AAB,30^FD$input1$^FS\n^FO75,365^AAB,30^FD$input2$^FS\n\n^FO120,365^AAR,30^FD$input1$^FS\n^FO160,365^AAR,30^FD$input2$^FS\n^XZ'

export interface AppInfo {
  name: string
  subtitle: string
  zplExample: string
  zplRawEnabled: boolean
  cableLabelEnabled: boolean
  cableLabelZPLTemplate?: string
  // What "reset" in the Settings tab goes back to (server mode only).
  zplExampleDefault?: string
  cableLabelZPLTemplateDefault?: string
  textOverlayEnabled: boolean
  // Site-wide choices an admin makes in the Settings tab (server mode only).
  hiddenTabs?: string[]
  hiddenThemes?: string[]
  defaultTheme?: string | null
  // Per-theme colour choices (see theme-colors.ts).
  themeColors?: Record<string, Record<string, string>>
}

// What stikka-server serves as /config.json.
export interface StaticModeConfig {
  app: AppInfo
  server?: ServerFrontendConfig
}

export interface ServerFrontendConfig {
  // Base URL of stikka-server. Empty (the default) means the same origin
  // the app is served from, which is how stikka-server deploys it.
  url?: string
}

export interface PrinterInfo {
  index: number
  // stikka-server's id for the node (server mode only). Jobs are addressed
  // by it, so renaming a printer never breaks anything.
  nodeId?: string
  name: string
  serial: string
  // Free text the node reports (AT+details), shown next to the name.
  details: string
  type: string
  dpi: number
  label: {
    width: number         // mm
    length: number        // mm (0 = continuous)
    isRound: boolean
    verticalOffset: number
    cut: boolean
  }
  zplCompressionSupported: boolean
  // Brother QL raster protocol knobs (type "ql"/"brother_ql" only): the
  // frontend builds the whole raster stream itself (zpl-image.ts).
  qlPrintheadPx: number
  qlInvalidateBytes: number
  qlAutoCut: boolean
  qlFeedMarginDots: number
  qlRightMarginDots: number
  // Seiko SLP raster protocol knobs (type "seiko"/"seiko_slp" only).
  seikoMaxDots: number
  seikoDensity: number
  seikoSpeed: number
}

export interface FontInfo {
  name: string
  // Built-in fonts: a real path like /fonts/SomeFont.ttf. Uploaded fonts: a
  // a URL served by stikka-server (see uploadServerFont() in
  // server-client.ts) -- never an embedded data: URL.
  path: string
}

export interface PrintStats {
  printed_total: number
  printed_cats: number
  printed_dogs: number
  printed_nametags: number
  printed_uploaded_images: number
  printed_webcam_images: number
  printed_without_image: number
}

export type ImageSourceKind = 'none' | 'cat' | 'dog' | 'nametag' | 'upload' | 'webcam'

// What stikka-server reports: per-printer counters (by node_id), the older
// global bucket from before per-printer tracking, and the sum of both.
export interface ServerStats {
  total: PrintStats
  unassigned: PrintStats
  printers: Record<string, PrintStats>
}

export interface ScannedPrinter {
  name: string
  type: string
  connection: string
  serial: string
  dpi: number
  backend: string
  labelFormat: string
}

export interface TextElement {
  id: string
  text: string
  fontName: string
  textSize: number
  hAlign: 'Left' | 'Center' | 'Right'
  vAlign: 'Top' | 'Center' | 'Bottom'
  textOffsetX: number
  textOffsetY: number
  rotateText: number
  blackText: boolean
  outline: boolean
}

export function makeTextElement(fontName = ''): TextElement {
  return {
    id: 'text-' + Math.random().toString(36).slice(2),
    text: '',
    fontName,
    textSize: 36,
    hAlign: 'Center',
    vAlign: 'Center',
    textOffsetX: 0,
    textOffsetY: 0,
    rotateText: 0,
    blackText: true,
    outline: true,
  }
}

export interface AppState {
  // Printers / fonts
  printers: PrinterInfo[]
  fonts: FontInfo[]
  selectedPrinterIndex: number

  // Image source
  sourceImageURL: string | null
  imageSourceKind: ImageSourceKind

  // Image adjustments
  cropImage: boolean
  imgOffsetX: number      // pixels
  imgOffsetY: number      // pixels
  rotateImageAngle: number   // 0 | 90 | 180 | 270

  // Levels / filter
  blackPoint: number      // 0–255
  whitePoint: number      // 0–255
  contrast: number        // 0.3–3.0
  ditherPreview: boolean
  comicFilter: boolean

  // Text overlays
  fontName: string
  textElements: TextElement[]

  // Barcode
  barcodeData: string
  barcodeType: 'QR' | 'Code128' | 'Aztec' | 'DataMatrix'
  barcodeSize: number
  barcodeOffsetX: number
  barcodeOffsetY: number
  barcodeRotate: number
  barcodeHAlign: 'Left' | 'Center' | 'Right'
  barcodeVAlign: 'Top' | 'Center' | 'Bottom'
  barcodeLabel: boolean
  barcodeCanvas: HTMLCanvasElement | null

  // Raw ZPL
  rawZPL: string

  // Cable Label ZPL template
  cableLabelZPLTemplate: string
}

export function defaultState(): AppState {
  return {
    printers: [],
    fonts: [],
    selectedPrinterIndex: 0,

    sourceImageURL: null,
    imageSourceKind: 'none',

    cropImage: false,
    imgOffsetX: 0,
    imgOffsetY: 0,
    rotateImageAngle: 0,

    blackPoint: 5,
    whitePoint: 250,
    contrast: 1.0,
    ditherPreview: true,
    comicFilter: false,

    fontName: '',
    textElements: [makeTextElement()],

    barcodeData: '',
    barcodeType: 'QR',
    barcodeSize: 3,
    barcodeOffsetX: 0,
    barcodeOffsetY: 0,
    barcodeRotate: 0,
    barcodeHAlign: 'Center',
    barcodeVAlign: 'Center',
    barcodeLabel: false,
    barcodeCanvas: null,

    rawZPL: DEFAULT_RAW_ZPL,
    cableLabelZPLTemplate: DEFAULT_CABLE_LABEL_ZPL_TEMPLATE,
  }
}
