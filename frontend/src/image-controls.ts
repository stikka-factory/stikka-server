// Image source management (random cat/dog, webcam, upload) and the Image
// Options panel built on top of it.
import * as api from './mqtt-api'
import { renderPDFPageAsDataURL } from './pdf'
import { state } from './app-state'
import { schedulePreview } from './preview'
import { el, slider, resetSlider, toggle, select, section, btn } from './dom-helpers'

export function revokeSource(): void {
  if (state.sourceImageURL) {
    URL.revokeObjectURL(state.sourceImageURL)
    state.sourceImageURL = null
  }
}

async function loadRandomImage(kind: 'cat' | 'dog' | 'dino'): Promise<void> {
  revokeSource()
  try {
    const url = await api.fetchRandomImage(kind)
    state.sourceImageURL = url
    state.imageSourceKind = kind
    schedulePreview()
  } catch (e) {
    alert('Failed to load image: ' + e)
  }
}

export async function handleFileUpload(file: File): Promise<void> {
  revokeSource()
  try {
    if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
      state.sourceImageURL = await renderPDFPageAsDataURL(file)
    } else {
      state.sourceImageURL = URL.createObjectURL(file)
    }
    state.imageSourceKind = 'upload'
    schedulePreview()
  } catch (e) {
    alert('Could not load upload: ' + (e instanceof Error ? e.message : String(e)))
  }
}

export function buildImageControls(webcam: { open: () => void }): HTMLElement {
  return section('Image Options',
    el('div', { class: 'btn-grid' },
      btn('Get Cat', 'btn btn-small', () => loadRandomImage('cat')),
      btn('Get Dog', 'btn btn-small', () => loadRandomImage('dog')),
      btn('Webcam', 'btn btn-small', () => webcam.open()),
      btn('Clear', 'btn btn-small btn-danger', () => {
        revokeSource()
        state.imageSourceKind = 'none'
        schedulePreview()
      }),
    ),
    el('div', { class: 'toggle-row' },
      toggle('Crop', state.cropImage, v => { state.cropImage = v; schedulePreview() }),
      toggle('Comic', state.comicFilter, v => { state.comicFilter = v; schedulePreview() }),
      toggle('Dither', state.ditherPreview, v => { state.ditherPreview = v; schedulePreview() }),
    ),
    slider('Black', 0, 255, 1, state.blackPoint, v => { state.blackPoint = v; schedulePreview() }),
    slider('White', 0, 255, 1, state.whitePoint, v => { state.whitePoint = v; schedulePreview() }),
    slider('Contrast', 0.3, 3.0, 0.1, state.contrast, v => { state.contrast = v; schedulePreview() }),
    ...(() => {
      const xOff = slider('X-Offset', -200, 200, 1, state.imgOffsetX, v => { state.imgOffsetX = v; schedulePreview() })
      const yOff = slider('Y-Offset', -200, 200, 1, state.imgOffsetY, v => { state.imgOffsetY = v; schedulePreview() })
      const rot = select('Rotate Image', ['0', '90', '180', '270'] as const, String(state.rotateImageAngle) as '0', v => {
        state.rotateImageAngle = parseInt(v)
        state.imgOffsetX = 0; state.imgOffsetY = 0
        resetSlider(xOff, 0); resetSlider(yOff, 0)
        schedulePreview()
      })
      return [rot, xOff, yOff] as HTMLElement[]
    })(),
  )
}
