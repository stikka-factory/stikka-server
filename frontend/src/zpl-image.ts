function decodeDataURL(dataURL: string): { mime: string; base64: string } {
  const match = dataURL.match(/^data:([^;]+);base64,(.+)$/)
  if (!match) {
    throw new Error('Expected a base64 data URL')
  }
  return {
    mime: match[1],
    base64: match[2],
  }
}

async function loadImageFromDataURL(dataURL: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Could not decode image'))
    img.src = dataURL
  })
}

function thresholdToMonoBytes(canvas: HTMLCanvasElement): { bytesPerRow: number; bytes: Uint8Array } {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not create canvas context')

  const { width, height } = canvas
  const img = ctx.getImageData(0, 0, width, height)
  const d = img.data
  const bytesPerRow = Math.ceil(width / 8)
  const out = new Uint8Array(bytesPerRow * height)

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4
      const gray = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]
      const isBlack = gray < 128
      if (isBlack) {
        const bi = y * bytesPerRow + (x >> 3)
        const mask = 0x80 >> (x & 7)
        out[bi] |= mask
      }
    }
  }

  return { bytesPerRow, bytes: out }
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map(v => v.toString(16).padStart(2, '0').toUpperCase())
    .join('')
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

async function deflateZlib(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes.slice().buffer]).stream().pipeThrough(new CompressionStream('deflate'))
  const buffer = await new Response(stream).arrayBuffer()
  return new Uint8Array(buffer)
}

// CRC-16/XMODEM (poly 0x1021, init 0x0000, MSB-first, no reflection, no
// final XOR) computed over the *base64 text* -- verified byte-for-byte
// against a real Z64-compressed ZPL sample from a third-party converter
// that a real printer accepted. The earlier reflected CRC-16-CCITT variant
// (poly 0x8408/init 0xFFFF/complement+byteswap, modeled on the zebrafy
// library) produced a different value for the same input and was silently
// rejected on real hardware -- a CRC mismatch aborts the ^GF download with
// no error on the wire, indistinguishable from the printer not supporting
// :Z64:/:B64: at all. Not every printer supports this framing regardless,
// which is why it's opt-in per printer via the `compressionSupported`
// capability flag, not assumed.
function crc16CCITT(bytes: Uint8Array): number {
  let crc = 0x0000
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << 8
    for (let b = 0; b < 8; b++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
    }
  }
  return crc & 0xffff
}

function crcHex4(n: number): string {
  return n.toString(16).toUpperCase().padStart(4, '0')
}

// Returns both the ^GF data-string parameter and the byte-count (b) value
// that should go with it. For compressed (:Z64:) fields, byte-count is set
// equal to the uncompressed graphic-field count (c) rather than the actual
// transmitted string length -- matching a real Z64 sample (from a
// third-party converter) that a real printer accepted. The printer likely
// doesn't use byte-count to delimit compressed data at all (it relies on
// the self-terminating ":...:CRC" structure instead), so this mirrors what
// working encoders do rather than a value confirmed to be independently
// load-bearing.
async function buildGraphicField(
  monoBytes: Uint8Array,
  compressionSupported: boolean,
): Promise<{ dataString: string; binaryByteCount: number }> {
  if (!compressionSupported || typeof CompressionStream === 'undefined') {
    const dataString = bytesToHex(monoBytes)
    return { dataString, binaryByteCount: dataString.length }
  }
  const compressed = await deflateZlib(monoBytes)
  const b64 = bytesToBase64(compressed)
  const b64Bytes = new TextEncoder().encode(b64)
  const crc = crcHex4(crc16CCITT(b64Bytes))
  return { dataString: `:Z64:${b64}:${crc}`, binaryByteCount: monoBytes.length }
}

export async function imageDataURLToZPL(
  dataURL: string,
  dpi: number,
  labelWidthMm: number,
  labelLengthMm: number,
  verticalOffsetMm = 0,
  compressionSupported = false,
): Promise<string> {
  const decoded = decodeDataURL(dataURL)
  if (!decoded.mime.startsWith('image/')) {
    throw new Error('Payload is not an image data URL')
  }

  const src = await loadImageFromDataURL(dataURL)

  const widthPx = Math.max(1, Math.round((labelWidthMm / 25.4) * dpi))
  const fallbackHeightPx = Math.max(1, Math.round((src.naturalHeight / src.naturalWidth) * widthPx))
  const contentHeightPx = labelLengthMm > 0
    ? Math.max(1, Math.round((labelLengthMm / 25.4) * dpi))
    : fallbackHeightPx

  // Continuous/endless media has no die-cut length calibrated on the printer
  // to align to, so content can otherwise print flush against the tear-off
  // line with no margin to cut by. A fixed 3mm quiet zone is added top and
  // bottom in that case; fixed-length (gap-sensed/die-cut) media keeps its
  // existing behavior of filling the full calibrated length.
  const endlessBorderMm = 3
  const borderPx = labelLengthMm > 0 ? 0 : Math.round((endlessBorderMm / 25.4) * dpi)
  const heightPx = contentHeightPx + borderPx * 2

  const canvas = document.createElement('canvas')
  canvas.width = widthPx
  canvas.height = heightPx

  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not create canvas context')
  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, widthPx, heightPx)
  ctx.drawImage(src, 0, borderPx, widthPx, contentHeightPx)

  const { bytesPerRow, bytes: monoBytes } = thresholdToMonoBytes(canvas)
  const yOffsetDots = Math.max(0, Math.round((verticalOffsetMm / 25.4) * dpi))

  const graphicFieldCount = monoBytes.length
  const { dataString, binaryByteCount } = await buildGraphicField(monoBytes, compressionSupported)

  // Deliberately no ^PW/^LL for fixed-length (gap-sensed/die-cut) media:
  // that label's width/length are already calibrated on the printer (front
  // panel / prior ^JU calibration), same as the working raw-ZPL example and
  // cable label template. Forcing an explicit ^PW/^LL that doesn't land on
  // the printer's exact calibrated dot count is a common cause of a silent
  // pause/reject on gap-sensed media -- nothing prints and nothing is
  // reported back over the raw socket, since there's no ack channel on
  // port 9100.
  //
  // Continuous/endless media (labelLengthMm <= 0) is the opposite case:
  // there's no die-cut length calibrated on the printer to preserve, so
  // without an explicit ^LL the printer falls back to whatever length was
  // last stored (unrelated to this job's actual content), printing at a
  // fixed length regardless of the image's real aspect ratio. So ^LL is
  // set explicitly here to match the dynamically computed heightPx.
  const header = labelLengthMm > 0 ? ['^XA'] : ['^XA', `^LL${heightPx}`]

  return [
    ...header,
    `^FO0,${yOffsetDots}`,
    `^GFA,${binaryByteCount},${graphicFieldCount},${bytesPerRow},${dataString}`,
    '^FS',
    '^XZ',
  ].join('\n')
}

// ── Brother QL raster protocol (client-side) ────────────────────────────────
//
// Ported from esp32/src/targets/ql_raster.cpp, which used to do this same
// conversion on-device after decoding a PNG the frontend sent it. Doing it
// here instead means the wire payload is the final printer-ready raster
// stream: rowBytes x targetHeight + a small fixed header/footer, bounded and
// predictable from the label's physical dimensions alone -- completely
// independent of image content (photo vs text, dithered vs flat), unlike a
// PNG's size which is entirely at the mercy of how compressible the content
// happens to be. The ESP32 side becomes a pure byte-forwarder (targetSend()),
// same as the "zpl" protocol already was, and no longer needs PNGdec at all.
//
// Command byte sequence (order + values) is taken from the same reference
// implementation ql_raster.cpp cited (github.com/pklaus/brother_ql,
// raster.py/conversion.py). See that file's header comment for what this
// deliberately doesn't replicate (real dithering,
// red/black, 600dpi, status read-back).

export interface QLRasterOptions {
  printheadPx: number      // 720 (standard family) or 1296 (QL-11xx wide)
  invalidateBytes: number  // 200 = most models, 400 = QL-800/810W/820NWB
  autoCut: boolean
  feedMarginDots: number
  rightMarginDots: number  // 0 = Brother's value for the media (centered otherwise); >0 = distance from the head's right edge
  labelWidthMm: number
  labelLengthMm: number    // 0 = continuous/endless
}

// Brother's media table (pklaus/brother_ql labels.py), at 300 dpi: the
// printable area in dots and its distance from the head's right edge. The
// media sits against one side of the head, not in its middle, so centering
// the image on the head puts it off-centre on anything but 62 mm.
// [width mm, length mm (0 = continuous), printable width, printable length, offset_r]
const QL_MEDIA: Array<[number, number, number, number, number]> = [
  [12, 0, 106, 0, 29], [29, 0, 306, 0, 6], [38, 0, 413, 0, 12], [50, 0, 554, 0, 12],
  [54, 0, 590, 0, 0], [62, 0, 696, 0, 12], [102, 0, 1164, 0, 12], [104, 0, 1200, 0, 12],
  [17, 54, 165, 566, 0], [17, 87, 165, 956, 0], [23, 23, 202, 202, 42], [29, 42, 306, 425, 6],
  [29, 90, 306, 991, 6], [38, 90, 413, 991, 12], [39, 48, 425, 495, 6], [52, 29, 578, 271, 0],
  [60, 87, 672, 954, 18], [62, 29, 696, 271, 12], [62, 100, 696, 1109, 12], [102, 51, 1164, 526, 12],
  [102, 153, 1164, 1660, 12], [104, 164, 1200, 1822, 12],
  // Round die-cut (d12, d24, d58).
  [12, 12, 94, 94, 113], [24, 24, 236, 236, 42], [58, 58, 618, 618, 51],
]
// The wide heads (1296 dots: QL-1050/1060N/11xx) add this to every offset.
const QL_WIDE_EXTRA_OFFSET = 44

// The media entry for a label size, allowing 1 mm either way (a label's
// nominal size and what the printer reports can differ, e.g. 60x86 vs 60x87).
export function qlMedia(widthMm: number, lengthMm: number, printheadPx: number): { widthPx: number; lengthPx: number; offsetR: number } | null {
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1
  const m = QL_MEDIA.find(([w, l]) => near(w, widthMm) && (l === 0 ? lengthMm <= 0 : lengthMm > 0 && near(l, lengthMm)))
  if (!m) return null
  return { widthPx: m[2], lengthPx: m[3], offsetR: m[4] + (printheadPx === 1296 ? QL_WIDE_EXTRA_OFFSET : 0) }
}

function buildQLHeader(opts: QLRasterOptions, printheadPx: number, targetHeightPx: number): number[] {
  const out: number[] = []
  const switchRaster = [0x1b, 0x69, 0x61, 0x01] // ESC i a 1
  out.push(...switchRaster)

  let remaining = Math.max(0, opts.invalidateBytes)
  while (remaining > 0) {
    const n = Math.min(remaining, 32)
    for (let i = 0; i < n; i++) out.push(0x00)
    remaining -= n
  }

  out.push(0x1b, 0x40) // ESC @ (init)
  out.push(...switchRaster)

  // Status information request (ESC i S). The reference implementation
  // (pklaus/brother_ql conversion.py) sends this unconditionally before
  // every job's media/quality command, even though it never reads back the
  // resulting status reply -- omitting it (as this port originally did,
  // matching the old firmware-side ql_raster.cpp) silently dropped jobs on
  // real hardware with no error, since nothing here reads a response either
  // way to notice the difference.
  out.push(0x1b, 0x69, 0x53)

  // Media & quality (ESC i z). mtype 0x0A = continuous/endless tape, 0x0B =
  // die-cut label. valid_flags sets all three media fields plus high print
  // quality (bits 1/2/3/6).
  const continuous = opts.labelLengthMm <= 0
  const mtype = continuous ? 0x0a : 0x0b
  const mwidth = Math.round(opts.labelWidthMm) & 0xff
  const mlength = continuous ? 0x00 : Math.round(opts.labelLengthMm) & 0xff
  const rnumber = targetHeightPx >>> 0
  out.push(
    0x1b, 0x69, 0x7a, // ESC i z
    0x80 | (1 << 1) | (1 << 2) | (1 << 3) | (1 << 6),
    mtype,
    mwidth,
    mlength,
    rnumber & 0xff,
    (rnumber >>> 8) & 0xff,
    (rnumber >>> 16) & 0xff,
    (rnumber >>> 24) & 0xff,
    0x00, // page 0 (single-page job)
    0x00,
  )

  if (opts.autoCut) {
    out.push(0x1b, 0x69, 0x4d, 0x40) // ESC i M, autocut on (bit 6)
    out.push(0x1b, 0x69, 0x41, 0x01) // ESC i A, cut every 1 label
  }

  // Expanded mode (ESC i K): cut_at_end mirrors autocut; 600dpi and
  // two-color printing aren't implemented, so both bits stay off.
  out.push(0x1b, 0x69, 0x4b, opts.autoCut ? (1 << 3) : 0x00)

  const feed = Math.max(0, opts.feedMarginDots) & 0xffff
  out.push(0x1b, 0x69, 0x64, feed & 0xff, (feed >>> 8) & 0xff) // ESC i d

  return out
}

// Nearest-neighbor resamples the source ImageData to targetWidthPx x
// targetHeightPx, thresholds each sampled pixel to black/white (gray < 128,
// matching the ESP32's former threshold), and bit-packs each row **mirrored**
// -- Brother's raster format expects lines flipped left-right (add_raster_data()
// in the reference raster.py flips before packing, rather than packing then
// reversing) -- at the offsetPx bit position, wrapped in a `0x67 0x00
// rowBytes` raster-line command per row.
function buildQLRasterRows(
  imgData: ImageData,
  targetWidthPx: number,
  targetHeightPx: number,
  offsetPx: number,
  printheadPx: number,
  rowBytes: number,
): number[] {
  const out: number[] = []
  const { width: srcWidth, height: srcHeight, data } = imgData
  const row = new Uint8Array(rowBytes)

  for (let ty = 0; ty < targetHeightPx; ty++) {
    const srcY = Math.min(srcHeight - 1, Math.floor((ty * srcHeight) / targetHeightPx))
    row.fill(0)

    for (let destX = 0; destX < targetWidthPx; destX++) {
      const srcX = Math.min(srcWidth - 1, Math.floor((destX * srcWidth) / targetWidthPx))
      const p = (srcY * srcWidth + srcX) * 4
      const gray = (299 * data[p] + 587 * data[p + 1] + 114 * data[p + 2]) / 1000
      if (gray < 128) {
        const bitPos = printheadPx - 1 - (offsetPx + destX)
        if (bitPos >= 0 && bitPos < printheadPx) {
          row[bitPos >> 3] |= 0x80 >> (bitPos & 7)
        }
      }
    }

    out.push(0x67, 0x00, rowBytes)
    for (let i = 0; i < rowBytes; i++) out.push(row[i])
  }

  return out
}

// Renders the label image at native 300dpi (Brother QL's fixed raster
// resolution, independent of whatever printer.dpi says -- same as the
// firmware never trusted a sent image's implied dpi either) and produces the
// complete printer-ready byte stream: header + one raster-line command per
// row + a single 0x1A (EOF) footer byte.
export async function imageDataURLToQLRasterBase64(dataURL: string, opts: QLRasterOptions): Promise<string> {
  const img = await loadImageFromDataURL(dataURL)
  const srcWidth = img.naturalWidth
  const srcHeight = img.naturalHeight
  const canvas = document.createElement('canvas')
  canvas.width = srcWidth
  canvas.height = srcHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not create canvas context')
  ctx.drawImage(img, 0, 0)
  const imgData = ctx.getImageData(0, 0, srcWidth, srcHeight)

  const printheadPx = opts.printheadPx === 1296 ? 1296 : 720
  const rowBytes = printheadPx / 8

  const nativeDpi = 300
  // Known media: scale the image to Brother's printable area and place it
  // where that area is on the head. A margin set on the printer still wins.
  const media = qlMedia(opts.labelWidthMm, opts.labelLengthMm, printheadPx)
  let targetWidthPx = media?.widthPx ?? Math.max(1, Math.round((opts.labelWidthMm / 25.4) * nativeDpi))
  if (targetWidthPx > printheadPx) targetWidthPx = printheadPx
  const targetHeightPx = opts.labelLengthMm > 0
    ? (media?.lengthPx || Math.max(1, Math.round((opts.labelLengthMm / 25.4) * nativeDpi)))
    : Math.max(1, Math.round((srcHeight / srcWidth) * targetWidthPx))

  const rightMargin = opts.rightMarginDots > 0 ? opts.rightMarginDots : media?.offsetR
  const offsetPx = rightMargin !== undefined
    ? Math.max(0, printheadPx - targetWidthPx - rightMargin)
    : Math.floor((printheadPx - targetWidthPx) / 2)

  const header = buildQLHeader(opts, printheadPx, targetHeightPx)
  const rows = buildQLRasterRows(imgData, targetWidthPx, targetHeightPx, offsetPx, printheadPx, rowBytes)
  const footer = 0x1a // last page, EOF

  console.log(`[print] ql raster: src=${srcWidth}x${srcHeight} target=${targetWidthPx}x${targetHeightPx} offset=${offsetPx} printheadPx=${printheadPx} bytes=${header.length + rows.length + 1}`)

  return bytesToBase64(new Uint8Array([...header, ...rows, footer]))
}

// ── Seiko SLP raster protocol (client-side) ─────────────────────────────────
//
// Ported from the historical Python backend driver (stikka_print_it.py,
// removed from this repo in commit b0aa804; recovered via
// `git show b0aa804~1:stikka_print_it.py`). Same move already made for
// Brother QL above: the ESP32 becomes a pure byte-forwarder and the wire
// payload is bounded/predictable from the label's physical dimensions alone,
// independent of image content.
//
// Two deliberate deviations from that ground truth:
// - The Python driver assumed its caller had already resized the image to
//   the exact target pixel size and did no resizing itself. This port has no
//   such caller, so it resizes here (nearest-neighbor, same approach as
//   buildQLRasterRows above).
// - Unlike QL (which hardcodes a fixed native 300dpi, since its raster
//   format has nothing dpi-dependent), Seiko's SETSPEED command genuinely
//   changes physical print resolution, so `opts.dpi` (the printer's real
//   dpi) drives target pixel size and the margin calculation here, not a
//   fixed constant.
//
// Command bytes (SLP-650 defaults on the right, all user-configurable via
// SeikoRasterOptions -- deliberately generic rather than a per-model lookup
// table, since other SLP models have different max dots/line):
//   0x04 <len> <data...>  -- one uncompressed raster row; trailing zero
//                            bytes are trimmed, so len can be < bytesPerRow
//   0x06 <mm>              -- set left margin in mm (centers the image
//                             within the printhead's full dot width --
//                             Seiko has a native centering primitive, unlike
//                             Brother QL's raster format, which has none)
//   0x0A                   -- advance one blank row
//   0x0B <n>               -- advance n blank rows (n <= 255, chunked)
//   0x0C                   -- eject/cut. Always sent once at the end,
//                             unconditionally -- unlike QL's autoCut, this
//                             isn't gated behind any config flag in the
//                             historical driver
//   0x0D 0x00|0x02         -- print speed: 0x00 draft, 0x02 fine/300dpi
//   0x0E <density>         -- print density, 0x00 = 100%
//
// Quirk carried over from the ground truth: blank-row advance commands are
// only flushed right before the next non-blank row -- trailing blank rows at
// the very end of a label are never fed at all. Preserved here for fidelity.
//
// What's deliberately not replicated, same philosophy as the QL/ZPL paths
// above: no dithering (plain threshold, gray < 128), no reading anything
// back from the printer.

export interface SeikoRasterOptions {
  maxDots: number       // 576 = SLP-650 hardware max dots/line; other SLP models differ
  density: number        // 0x00 = 100% density
  speed: number           // 0x00 = draft, 0x02 = fine/300dpi
  dpi: number             // printer's real dpi -- drives both target pixel size and margin_mm math
  labelWidthMm: number
  labelLengthMm: number   // 0 = continuous/endless
}

// Nearest-neighbor resamples the source ImageData to targetWidthPx x
// targetHeightPx, thresholds to black/white (gray < 128), bit-packs each row
// MSB-first with no mirroring (unlike QL, Seiko's raster format has no
// left-right flip quirk), and emits it as a stream of 0x04/0x06/0x0A/0x0B
// commands -- blank-row runs collapsed into feed commands, non-blank rows
// trimmed of trailing zero bytes -- matching the historical _build_slp_job.
function buildSeikoRowCommands(
  imgData: ImageData,
  targetWidthPx: number,
  targetHeightPx: number,
): { bytesPerRow: number; commands: number[] } {
  const bytesPerRow = Math.ceil(targetWidthPx / 8)
  const { width: srcWidth, height: srcHeight, data } = imgData
  const out: number[] = []
  const row = new Uint8Array(bytesPerRow)
  let blanks = 0

  for (let ty = 0; ty < targetHeightPx; ty++) {
    const srcY = Math.min(srcHeight - 1, Math.floor((ty * srcHeight) / targetHeightPx))
    row.fill(0)
    let rowHasInk = false

    for (let destX = 0; destX < targetWidthPx; destX++) {
      const srcX = Math.min(srcWidth - 1, Math.floor((destX * srcWidth) / targetWidthPx))
      const p = (srcY * srcWidth + srcX) * 4
      const gray = (299 * data[p] + 587 * data[p + 1] + 114 * data[p + 2]) / 1000
      if (gray < 128) {
        row[destX >> 3] |= 0x80 >> (destX & 7)
        rowHasInk = true
      }
    }

    if (!rowHasInk) {
      blanks++
      continue
    }

    while (blanks > 0) {
      if (blanks === 1) {
        out.push(0x0a)
        blanks = 0
      } else {
        const n = Math.min(blanks, 255)
        out.push(0x0b, n)
        blanks -= n
      }
    }

    let rowLen = bytesPerRow
    while (rowLen > 1 && row[rowLen - 1] === 0) rowLen--
    out.push(0x04, rowLen)
    for (let i = 0; i < rowLen; i++) out.push(row[i])
  }

  return { bytesPerRow, commands: out }
}

export async function imageDataURLToSeikoRasterBase64(dataURL: string, opts: SeikoRasterOptions): Promise<string> {
  const img = await loadImageFromDataURL(dataURL)
  const srcWidth = img.naturalWidth
  const srcHeight = img.naturalHeight
  const canvas = document.createElement('canvas')
  canvas.width = srcWidth
  canvas.height = srcHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not create canvas context')
  ctx.drawImage(img, 0, 0)
  const imgData = ctx.getImageData(0, 0, srcWidth, srcHeight)

  const dpi = opts.dpi > 0 ? opts.dpi : 300
  const maxDots = Math.max(8, opts.maxDots)

  let targetWidthPx = Math.max(1, Math.round((opts.labelWidthMm / 25.4) * dpi))
  if (targetWidthPx > maxDots) targetWidthPx = maxDots
  const targetHeightPx = opts.labelLengthMm > 0
    ? Math.max(1, Math.round((opts.labelLengthMm / 25.4) * dpi))
    : Math.max(1, Math.round((srcHeight / srcWidth) * targetWidthPx))

  const { bytesPerRow, commands } = buildSeikoRowCommands(imgData, targetWidthPx, targetHeightPx)

  // Centre within the full printhead width via the native margin command --
  // half the unused dot headroom, converted dots -> mm.
  const marginDots = Math.max(0, maxDots - bytesPerRow * 8)
  const marginMm = Math.max(0, Math.min(255, Math.round(12.7 * marginDots / dpi)))

  const header = [
    0x06, marginMm,
    0x0e, opts.density & 0xff,
    0x0d, opts.speed & 0xff,
  ]
  const footer = [0x0c]

  console.log(`[print] seiko raster: src=${srcWidth}x${srcHeight} target=${targetWidthPx}x${targetHeightPx} bytesPerRow=${bytesPerRow} marginMm=${marginMm} bytes=${header.length + commands.length + footer.length}`)

  return bytesToBase64(new Uint8Array([...header, ...commands, ...footer]))
}
