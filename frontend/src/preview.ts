// Debounced on-screen preview, shared by every control panel that can
// affect the rendered label (image, text overlay, barcode, printer choice).
import { renderLabel } from './editor'
import { state } from './app-state'

let previewTimer: number | null = null
let previewCanvas: HTMLCanvasElement | null = null
let previewRendering = false

export function setPreviewCanvas(canvas: HTMLCanvasElement): void {
  previewCanvas = canvas
}

export function schedulePreview(): void {
  if (previewTimer !== null) clearTimeout(previewTimer)
  previewTimer = window.setTimeout(() => updatePreview(), 300)
}

async function updatePreview(): Promise<void> {
  if (!previewCanvas) return
  const printer = state.printers[state.selectedPrinterIndex]
  if (!printer) {
    const ctx = previewCanvas.getContext('2d')!
    ctx.clearRect(0, 0, previewCanvas.width, previewCanvas.height)
    return
  }

  if (previewRendering) return
  previewRendering = true
  try {
    // Render the on-screen preview as plain grayscale instead of the actual
    // dithered print pattern -- a dither is a print-resolution pattern that
    // aliases badly once the browser scales it down to fit the preview box,
    // making the preview look worse than the actual print. Print/Download
    // still render pixel-for-pixel what gets sent to the printer (see those
    // handlers in ui.ts).
    const rendered = await renderLabel(state, printer, { preview: true })
    if (previewCanvas) {
      previewCanvas.width = rendered.width
      previewCanvas.height = rendered.height
      previewCanvas.getContext('2d')!.drawImage(rendered, 0, 0)
    }
  } catch (e) {
    console.error('Preview render error:', e)
  } finally {
    previewRendering = false
  }
}
