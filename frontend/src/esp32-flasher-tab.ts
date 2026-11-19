import * as api from './api'
import { el, btn, select, section } from './dom-helpers'
import { buildAtCommissionSection } from './at-commission'

interface FirmwareEnvEntry {
  env: string
  manifestURL: string
  firmwareURL: string
}

interface RawFirmwareEnv {
  env: string
  basePath: string
  manifest?: string
  files?: { firmware?: string }
}

interface FirmwareIndex {
  default?: string
  environments?: RawFirmwareEnv[]
}

function resolveEntry(raw: RawFirmwareEnv): FirmwareEnvEntry {
  const manifestURL = new URL(
    `${import.meta.env.BASE_URL}firmware/${raw.env}/${raw.manifest ?? 'manifest.json'}`,
    window.location.href,
  ).toString()
  const firmwareURL = new URL(
    `${import.meta.env.BASE_URL}firmware/${raw.env}/${raw.files?.firmware ?? 'firmware.bin'}`,
    window.location.href,
  ).toString()
  return { env: raw.env, manifestURL, firmwareURL }
}

export function buildESP32FlasherTab(): HTMLElement {
  const root = el('div', { class: 'tab-content esp32-flasher-tab' })
  const statusEl = el('div', { class: 'status-msg hidden' })
  const selectorWrap = el('div', { class: 'hidden' })
  const directFlashWrap = el('div', { class: 'esp32-direct-flash-wrap hidden' })
  const installEl = document.createElement('esp-web-install-button') as HTMLElement
  const installButton = btn('Flash Stikka Firmware', 'btn btn-primary btn-large', () => {})
  installButton.setAttribute('slot', 'activate')
  installEl.append(installButton)
  const downloadLink = el('a', { class: 'btn btn-secondary', href: '#' }, 'Download firmware.bin')
  directFlashWrap.append(el('div', { class: 'btn-row' }, installEl, downloadLink))

  function showEntry(entry: FirmwareEnvEntry): void {
    installEl.setAttribute('manifest', entry.manifestURL)
    downloadLink.href = entry.firmwareURL
    downloadLink.setAttribute('download', `stikka-${entry.env}-firmware.bin`)
    directFlashWrap.classList.remove('hidden')
    statusEl.textContent = `Ready: ${entry.env}`
    statusEl.className = 'status-msg status-ok'
    statusEl.classList.remove('hidden')
  }

  function showError(message: string): void {
    installEl.removeAttribute('manifest')
    directFlashWrap.classList.add('hidden')
    statusEl.textContent = message
    statusEl.className = 'status-msg status-err'
    statusEl.classList.remove('hidden')
  }

  const firmwareIndexURL = `${import.meta.env.BASE_URL}firmware/index.json`
  fetch(firmwareIndexURL, { cache: 'no-store' })
    .then(async res => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json() as Promise<FirmwareIndex>
    })
    .then(index => {
      const rawEnvs = index.environments ?? []
      // The index names the default build (the bling variant); fall back to the first.
      const first = rawEnvs.find(e => e.env === index.default) ?? rawEnvs[0]
      if (!first) {
        throw new Error('No firmware environments found in index.json')
      }
      if (rawEnvs.length > 1) {
        selectorWrap.append(
          select('Board variant', rawEnvs.map(e => e.env), first.env, envName => {
            const raw = rawEnvs.find(e => e.env === envName)
            if (raw) showEntry(resolveEntry(raw))
          }),
        )
        selectorWrap.classList.remove('hidden')
      }
      showEntry(resolveEntry(first))
    })
    .catch(err => {
      showError(`Firmware index missing. Run build-firmware first. (${String(err)})`)
    })

  root.append(
    section('1. Flash the firmware',
      statusEl,
      selectorWrap,
      directFlashWrap,
      el('p', {}, 'Direct flashing works in Chromium-based browsers over HTTPS or localhost.'),
      el('p', {}, 'After first boot, if Wi-Fi is not configured or cannot connect, the firmware starts a fallback access point. Connect to it to choose your printer brand and connection method, then finish setup on your normal network.'),
      el('p', {},
        'Fallback AP SSID: ',
        el('code', {}, 'Stikka-<chip suffix>'),
        ' | Password: ',
        el('code', {}, 'stikkaesp32'),
        ' | AP IP: ',
        el('code', {}, '1.2.3.4'),
      ),
    ),
    buildAtCommissionSection(),
    buildPairingSection(),
  )

  return root
}

// Anyone can request a pairing code -- POST /api/pairing-codes needs no
// auth (see stikka-server's routes/api.ts) -- so pairing a new printer is
// self-service: get a code here, then enter it (and the server address)
// into the device's own setup page, reached via the fallback AP above.
function buildPairingSection(): HTMLElement {
  const nameInput = el('input', { type: 'text', placeholder: 'Name (optional, e.g. front-desk)' })
  const statusEl = el('div', { class: 'status-msg hidden' })
  const resultEl = el('div', { class: 'pairing-result hidden' })
  const getCodeBtn = btn('Get pairing code', 'btn btn-secondary', async () => {
    getCodeBtn.disabled = true
    statusEl.classList.add('hidden')
    try {
      const { code, expires_at } = await api.createPairingCode(
        (nameInput as HTMLInputElement).value.trim() || undefined,
      )
      const minutesLeft = Math.max(1, Math.round((new Date(expires_at).getTime() - Date.now()) / 60000))
      resultEl.innerHTML = ''
      resultEl.append(
        el('div', { class: 'pairing-code' }, code),
        el('p', {},
          `Enter this code and the server address below into the device's setup page. Expires in about ${minutesLeft} minute${minutesLeft === 1 ? '' : 's'}.`,
        ),
        el('p', {}, el('code', {}, api.getServerURL())),
      )
      resultEl.classList.remove('hidden')
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      statusEl.textContent = 'Could not get a pairing code: ' + msg
      statusEl.className = 'status-msg status-err'
      statusEl.classList.remove('hidden')
    } finally {
      getCodeBtn.disabled = false
    }
  })
  return section('Add a Printer',
    el('p', {}, "Already flashed? Get a one-time code to pair it to this server."),
    el('div', { class: 'select-row' }, el('label', {}, 'Name'), nameInput),
    getCodeBtn,
    statusEl,
    resultEl,
  )
}
