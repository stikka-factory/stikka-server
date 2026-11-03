import { el, btn } from './dom-helpers'

export function buildWebcamDialog(onCapture: (dataURL: string) => void): { dialog: HTMLDialogElement; open: () => void } {
  const video = document.createElement('video')
  video.className = 'webcam-video'
  video.autoplay = true
  video.playsInline = true
  video.muted = true
  const countdownEl = el('div', { class: 'countdown hidden' })
  const captureBtn = btn('Capture', 'btn btn-brand', () => doCapture())
  const cancelBtn = btn('Cancel', 'btn btn-outline', () => {
    stopStream()
    dialog.close()
  })
  const cameraSelect = el('select', { class: 'hidden' })

  const dialog = el('dialog', { class: 'webcam-dialog' },
    el('div', { class: 'webcam-content' },
      el('h3', {}, 'Take a Photo'),
      video,
      countdownEl,
      cameraSelect,
      el('div', { class: 'webcam-actions' }, cancelBtn, captureBtn),
    ),
  )

  let stream: MediaStream | null = null

  function stopStream(): void {
    stream?.getTracks().forEach(t => t.stop())
    stream = null
  }

  async function startStream(deviceId?: string): Promise<void> {
    stopStream()
    const constraints: MediaStreamConstraints = {
      video: deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } },
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints)
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({ video: true })
    }
    ;(video as HTMLVideoElement).srcObject = stream

    const devices = await navigator.mediaDevices.enumerateDevices()
    const cameras = devices.filter(d => d.kind === 'videoinput')
    cameraSelect.innerHTML = ''
    cameras.forEach((c, i) => {
      const o = el('option', { value: c.deviceId }, c.label || `Camera ${i + 1}`)
      cameraSelect.append(o)
    })
    if (cameras.length > 1) cameraSelect.classList.remove('hidden')
    else cameraSelect.classList.add('hidden')
  }

  cameraSelect.addEventListener('change', () => startStream((cameraSelect as HTMLSelectElement).value))

  async function doCapture(): Promise<void> {
    captureBtn.disabled = true
    countdownEl.classList.remove('hidden')
    for (const n of [3, 2, 1]) {
      countdownEl.textContent = String(n)
      await new Promise(r => setTimeout(r, 1000))
    }
    countdownEl.classList.add('hidden')

    const v = video as HTMLVideoElement
    if (!v.videoWidth) {
      alert('No webcam frame available yet. Try again.')
      captureBtn.disabled = false
      return
    }
    const canvas = document.createElement('canvas')
    canvas.width = v.videoWidth
    canvas.height = v.videoHeight
    canvas.getContext('2d')!.drawImage(v, 0, 0)
    const dataURL = canvas.toDataURL('image/png')
    stopStream()
    dialog.close()
    onCapture(dataURL)
    captureBtn.disabled = false
  }

  function open(): void {
    if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
      alert('Camera access requires HTTPS.')
      return
    }
    dialog.showModal()
    startStream().catch(e => {
      dialog.close()
      alert('Could not access webcam: ' + e.message)
    })
  }

  document.body.append(dialog)
  return { dialog, open }
}
