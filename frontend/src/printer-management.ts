// Settings > Printers: remote management. Lists every printer with its
// firmware, and pushes the matching image from this server's firmware
// catalog to the ones that are online. Also where unused printers are deleted.

import {
  deleteServerPrinter,
  fetchFirmwareCatalog,
  getServerPrinterEntries,
  onServerPrintersChanged,
  requestFirmwareUpdate,
  type FirmwareImage,
  type ServerPrinterEntry,
} from './server-client'
import { btn, el, section } from './dom-helpers'

const BUSY = new Set(['requested', 'downloading', 'flashing', 'rebooting'])
// An update the node never reported on (it vanished mid-way) stops counting
// as running after this long; the server lets a retry through at the same point.
const STALE_MS = 5 * 60_000

type Msg = { set: (m: string, ok: boolean) => void; el: HTMLElement }

function updateBusy(e: ServerPrinterEntry): boolean {
  const u = e.update
  if (!u || !BUSY.has(u.status)) return false
  return !u.at || Date.now() - Date.parse(u.at) < STALE_MS
}

function updateText(e: ServerPrinterEntry): { text: string; cls: string } | null {
  const u = e.update
  if (!u) return null
  switch (u.status) {
    case 'requested': return { text: `Update to ${u.target} requested…`, cls: '' }
    case 'downloading': return { text: `Downloading ${u.target}…`, cls: '' }
    case 'flashing': return { text: `Flashing ${u.target}…`, cls: '' }
    case 'rebooting': return { text: `Rebooting into ${u.target}…`, cls: '' }
    case 'failed': return { text: `Update to ${u.target} failed${u.message ? `: ${u.message}` : ''}`, cls: 'status-err' }
    case 'done': return { text: `Updated to ${u.target}`, cls: 'status-ok' }
  }
}

export function buildPrinterManagement(
  makeStatus: () => Msg,
  fail: (msg: Msg, e: unknown) => void,
): { el: HTMLElement; stop: () => void } {
  let catalog: FirmwareImage[] = []
  let catalogError = ''
  // Environment picked for printers that don't report their build.
  const chosenEnv = new Map<string, string>()

  const msg = makeStatus()
  const catalogEl = el('div', { class: 'settings-row' })
  const listEl = el('div', { class: 'printer-admin-list' })
  const unusedEl = el('div', { class: 'settings-printers' })
  const unusedMsg = makeStatus()

  const imageFor = (e: ServerPrinterEntry): FirmwareImage | undefined => {
    const env = e.firmwareEnv ?? chosenEnv.get(e.printer.nodeId ?? '') ?? catalog.find(i => i.is_default)?.env
    return catalog.find(i => i.env === env)
  }
  const outdated = (e: ServerPrinterEntry): boolean => {
    const image = imageFor(e)
    return Boolean(e.online && e.firmwareEnv && image && e.firmware !== image.version && !updateBusy(e))
  }

  async function update(e: ServerPrinterEntry, env?: string): Promise<void> {
    const nodeId = e.printer.nodeId
    if (!nodeId) return
    try {
      await requestFirmwareUpdate(nodeId, env)
      msg.set(`Update requested for "${e.printer.name}".`, true)
    } catch (err) {
      fail(msg, err)
    }
  }

  async function updateAll(): Promise<void> {
    const targets = getServerPrinterEntries().filter(outdated)
    if (targets.length === 0) { msg.set('Every online printer is up to date.', true); return }
    if (!window.confirm(`Update ${targets.length} printer${targets.length === 1 ? '' : 's'}? Each one reboots and is briefly offline.`)) return
    let started = 0
    for (const t of targets) {
      try {
        await requestFirmwareUpdate(t.printer.nodeId ?? '')
        started++
      } catch (err) {
        fail(msg, err)
        return
      }
    }
    msg.set(`Update requested for ${started} printer${started === 1 ? '' : 's'}.`, true)
  }

  function renderCatalog(): void {
    catalogEl.replaceChildren(
      el('span', { class: 'settings-grow' },
        catalogError
          ? catalogError
          : catalog.length === 0
            ? 'No firmware available on this server.'
            : 'Available: ' + catalog.map(i => `${i.env} ${i.version}`).join(' · ')),
      btn('Refresh', 'btn btn-outline btn-small', () => { void loadCatalog() }),
    )
  }

  async function loadCatalog(): Promise<void> {
    try {
      catalog = await fetchFirmwareCatalog()
      catalogError = ''
    } catch (err) {
      catalog = []
      catalogError = err instanceof Error ? err.message : String(err)
      fail(msg, err)
    }
    renderCatalog()
    renderList()
  }

  function renderList(): void {
    const entries = getServerPrinterEntries().filter(e => e.printer.nodeId)
    if (entries.length === 0) {
      listEl.replaceChildren(el('p', {}, 'No printers yet.'))
      renderUnused()
      return
    }
    const rows = entries.map(e => {
      const nodeId = e.printer.nodeId ?? ''
      const image = imageFor(e)
      const progress = updateText(e)
      const actions: HTMLElement[] = []
      if (e.online && !updateBusy(e)) {
        if (!e.firmwareEnv) {
          // Older firmware doesn't say which build it is: pick one.
          const sel = el('select', { class: 'settings-input' }) as HTMLSelectElement
          for (const i of catalog) sel.append(el('option', { value: i.env }, i.env))
          sel.value = chosenEnv.get(nodeId) ?? catalog.find(i => i.is_default)?.env ?? ''
          sel.addEventListener('change', () => chosenEnv.set(nodeId, sel.value))
          if (catalog.length > 0) {
            actions.push(sel, btn('Install', 'btn btn-primary btn-small', () => {
              if (window.confirm(`Install the "${sel.value}" build on "${e.printer.name}"? Choosing the wrong board variant can leave it unable to boot.`)) void update(e, sel.value)
            }))
          }
        } else if (image && e.firmware !== image.version) {
          actions.push(btn(`Update to ${image.version}`, 'btn btn-primary btn-small', () => { void update(e) }))
        } else if (image) {
          actions.push(btn('Reinstall', 'btn btn-outline btn-small', () => {
            if (window.confirm(`Reinstall ${image.version} on "${e.printer.name}"?`)) void update(e)
          }))
        }
      }
      return el('div', { class: 'printer-admin-row' },
        el('div', { class: 'printer-admin-main' },
          el('strong', {}, e.printer.name),
          el('span', { class: e.online ? 'status-ok' : 'status-err' }, e.online ? (e.busy ? ' · printing' : ' · online') : ' · offline'),
          e.printer.details ? el('div', {}, e.printer.details) : el('span'),
          el('div', {}, `Firmware ${e.firmware ?? 'unknown'}${e.firmwareEnv ? ` · ${e.firmwareEnv}` : ''}${outdated(e) && image ? ` · newer: ${image.version}` : ''}`),
          progress ? el('div', { class: progress.cls }, progress.text) : el('span'),
        ),
        el('div', { class: 'printer-admin-actions' }, ...actions),
      )
    })
    listEl.replaceChildren(...rows)
    renderUnused()
  }

  function renderUnused(): void {
    const offline = getServerPrinterEntries().filter(p => !p.online && p.printer.nodeId)
    if (offline.length === 0) {
      unusedEl.replaceChildren(el('p', {}, 'No offline printers.'))
      return
    }
    unusedEl.replaceChildren(
      ...offline.map(p => el('div', { class: 'settings-row' },
        el('span', { class: 'settings-grow' }, p.printer.name),
        btn('Delete', 'btn btn-danger btn-small', async () => {
          if (!window.confirm(`Delete printer "${p.printer.name}"? It has to be paired again to be used.`)) return
          try {
            await deleteServerPrinter(p.printer.nodeId ?? '')
            unusedMsg.set(`Deleted "${p.printer.name}".`, true)
          } catch (err) {
            fail(unusedMsg, err)
          }
        }),
      )),
    )
  }

  renderCatalog()
  renderList()
  void loadCatalog()
  const stop = onServerPrintersChanged(renderList)

  const root = el('div', {},
    section('Firmware',
      el('p', {}, 'Printers download the image matching their board variant from this server, check its checksum, flash it and reboot. A printer waits for a running print to finish first.'),
      catalogEl,
      el('div', { class: 'settings-row' }, btn('Update all outdated', 'btn btn-primary', () => { void updateAll() })),
      msg.el,
    ),
    section('Printers', listEl),
    section('Unused printers',
      el('p', {}, 'Printers that are currently offline. Deleting one revokes it.'),
      unusedEl,
      unusedMsg.el,
    ),
  )
  return { el: root, stop }
}
