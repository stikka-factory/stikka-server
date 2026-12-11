// Admin > Printers: remote management. Lists every printer with its
// firmware, lets an admin edit it with the commissioning form (name, label
// size, location and ZPL template through the server, the rest over USB), and pushes the
// matching image from this server's firmware
// catalog to the ones that are online. Also where unused printers are deleted.

import {
  deleteServerPrinter,
  fetchFirmwareCatalog,
  getServerPrinterEntries,
  onServerPrintersChanged,
  renameServerPrinter,
  requestFirmwareUpdate,
  setServerPrinterLabel,
  setServerPrinterLocation,
  setServerPrinterZplTemplate,
  type FirmwareImage,
  type ServerPrinterEntry,
} from './server-client'
import { btn, el, section } from './dom-helpers'
import {
  PRINTER_TYPES,
  WEB_SERIAL_NOTE,
  atRunOutput,
  atSettings,
  buildCommissionForm,
  checkCommissionValues,
  parseCoords,
  runAtCommission,
  webSerial,
  type CommissionValues,
} from './at-commission'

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

  // Which printer's edit form is open. The form element is kept across
  // re-renders, so a live printer update doesn't wipe what is being typed
  // (or a USB run in progress).
  let editing: string | null = null
  const forms = new Map<string, HTMLElement>()

  const entryFor = (nodeId: string): ServerPrinterEntry | undefined =>
    getServerPrinterEntries().find(x => x.printer.nodeId === nodeId)

  const fmtCoords = (c: { lat: number; lon: number }): string => `${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}`

  function closeForm(nodeId: string): void {
    forms.delete(nodeId)
    editing = null
    renderList()
  }

  // The commissioning form, filled in with what the server knows about the printer.
  function startValues(e: ServerPrinterEntry): Partial<CommissionValues> {
    const known = PRINTER_TYPES.find(t => t === e.connection)
    return {
      name: e.printer.name,
      details: e.printer.details,
      // A pin set here or on the printer shows as fixed; a Wi-Fi fix or none as automatic.
      location: e.coords && (e.coordsSource === 'manual' || e.coordsSource === 'node') ? 'fixed' : 'auto',
      coords: e.coords ? fmtCoords(e.coords) : '',
      type: known ?? '',
      dpi: e.reportedDpi ? String(e.reportedDpi) : '',
      width: String(e.printer.label.width),
      length: String(e.printer.label.length),
    }
  }

  function editForm(e: ServerPrinterEntry): HTMLElement {
    const nodeId = e.printer.nodeId ?? ''
    const kept = forms.get(nodeId)
    if (kept) return kept

    const form = buildCommissionForm(startValues(e), true)
    const base = form.initial
    const output = atRunOutput()
    // The ZPL tab's template for this printer (ZPL printers only).
    const isZpl = ['zpl', 'zebra'].includes(e.printer.type.toLowerCase())
    const zplArea = el('textarea', { class: 'zpl-textarea', rows: 8, placeholder: '(empty = the default ZPL template from the Templates tab)' }) as HTMLTextAreaElement
    zplArea.spellcheck = false
    zplArea.value = e.printer.zplTemplate ?? ''
    const outMsg: Msg = { set: output.setStatus, el: output.el[0] }
    let busy = false

    // Checks shared by both buttons; returns the values or says why not.
    const read = (): CommissionValues | null => {
      const v = form.values()
      const problem = checkCommissionValues(v, true)
      const width = Number(v.width), length = Number(v.length)
      if (!v.name) output.setStatus('Enter a name.', false)
      else if (problem) output.setStatus(problem, false)
      else if (!Number.isInteger(width) || width < 1 || !Number.isInteger(length) || length < 0) {
        output.setStatus('Label width must be at least 1 mm and length 0 or more (0 = endless).', false)
      } else if (v.dpi && !/^\d+$/.test(v.dpi)) output.setStatus('Resolution must be a whole number of dpi.', false)
      else if (v.port && !/^\d+$/.test(v.port)) output.setStatus('Port must be a number.', false)
      else return v
      return null
    }

    // Name, location pin and ZPL template live on the server, so they change
    // whether or not the printer is online.
    const saveServerSide = async (v: CommissionValues): Promise<void> => {
      const current = entryFor(nodeId)
      if (!current) throw new Error('This printer no longer exists.')
      if (v.name !== current.printer.name) await renameServerPrinter(nodeId, v.name)
      const locationChanged = v.location !== base.location || (v.location === 'fixed' && v.coords !== base.coords)
      if (locationChanged) {
        const pos = v.location === 'fixed' ? parseCoords(v.coords) : null
        if (pos && pos !== 'bad') await setServerPrinterLocation(nodeId, pos)
        else if (current.coordsSource === 'manual') await setServerPrinterLocation(nodeId, null)
      }
      if (isZpl && zplArea.value.trim() !== (current.printer.zplTemplate ?? '').trim()) {
        await setServerPrinterZplTemplate(nodeId, zplArea.value.trim() ? zplArea.value : null)
      }
    }

    const save = btn('Save', 'btn btn-primary btn-small', async () => {
      if (busy) return
      const v = read()
      if (!v) return
      const sizeChanged = v.width !== base.width || v.length !== base.length
      if (sizeChanged && !entryFor(nodeId)?.online) {
        output.setStatus('The printer is offline, so its label size cannot be changed through the server. Use "Apply over USB…".', false)
        return
      }
      // Everything else only reaches the printer over USB.
      const usbOnly = atSettings(v, base).filter(([k]) => !['label.width', 'label.length', 'location'].includes(k))
      busy = true
      try {
        await saveServerSide(v)
        if (sizeChanged) await setServerPrinterLabel(nodeId, Number(v.width), Number(v.length))
        if (usbOnly.length > 0) {
          output.setStatus(`Saved name, label size, location and ZPL template. ${usbOnly.map(([k]) => k).join(', ')} can only be changed over USB: use "Apply over USB…".`, true)
          return
        }
        msg.set(`Saved "${v.name}".`, true)
        closeForm(nodeId)
      } catch (err) {
        fail(outMsg, err)
      } finally {
        busy = false
      }
    })

    const usb = btn('Apply over USB…', 'btn btn-secondary btn-small', async () => {
      if (busy) return
      const v = read()
      if (!v) return
      const settings = atSettings(v, base)
      const expectName = entryFor(nodeId)?.printer.name ?? base.name
      busy = true
      save.disabled = usb.disabled = true
      output.reset()
      try {
        await saveServerSide(v)
        if (settings.length === 0) {
          msg.set(`Saved "${v.name}". Nothing else changed, so nothing was sent over USB.`, true)
          closeForm(nodeId)
          return
        }
        const done = await runAtCommission({ settings, expectName, log: output.log, setStatus: output.setStatus })
        msg.set(`"${v.name}": ${done}`, true)
        closeForm(nodeId)
      } catch (err) {
        fail(outMsg, err)
      } finally {
        busy = false
        save.disabled = usb.disabled = false
      }
    })

    const serial = Boolean(webSerial())
    const root = el('div', { class: 'printer-edit' },
      el('p', {}, 'The same settings as commissioning. "Save" changes the name, label size (printer online), location and ZPL template through the server. "Apply over USB…" also sends Wi-Fi, printer type, connection, resolution, details and the web UI password: connect the printer\'s programming/UART USB port and hold BOOT for 10 seconds when asked. Only changed fields are sent and the printer stays paired.'),
      form.el,
      ...(isZpl ? [el('label', {}, 'ZPL template ($Name$ placeholders become input fields or CSV columns in the ZPL tab)', zplArea)] : []),
      el('div', { class: 'settings-row' },
        save,
        ...(serial ? [usb] : []),
        btn('Cancel', 'btn btn-outline btn-small', () => { if (!busy) closeForm(nodeId) }),
      ),
      ...(serial ? [] : [el('p', {}, WEB_SERIAL_NOTE)]),
      ...output.el,
    )
    forms.set(nodeId, root)
    return root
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
        el('div', { class: 'printer-admin-actions' },
          ...(editing === nodeId ? [] : [btn('Edit', 'btn btn-outline btn-small', () => { editing = nodeId; renderList() })]),
          ...actions),
        ...(editing === nodeId ? [editForm(e)] : []),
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
