// Endpoints the web app talks to. Printing, fonts, stats and pairing a new
// printer stay open to anyone with the link, as they are today; managing an
// already-enrolled node (rename, revoke, pin location), the site settings and
// resetting the stats need ADMIN_TOKEN.

import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { adminTokenMatches, bearerToken, hashPassword, newPairingCode, passwordMatchesHash } from '../auth.js'
import type { Config } from '../config.js'
import type { Db } from '../db.js'
import { listFirmware } from '../firmware.js'
import { isStatsKind, NameTakenError, type Hub } from '../hub.js'
import type { LogBuffer } from '../log-buffer.js'
import { PayloadType } from '../protocol.js'

const PairingBody = z.object({ name: z.string().max(64).optional() })
const RenameBody = z.object({ name: z.string() })
// env: only needed for a node that predates firmware_env in its hello.
const FirmwareBody = z.object({ env: z.string().max(64).optional() })
const LabelBody = z.object({ width: z.number().int().min(1).max(300), length: z.number().int().min(0).max(2000) })
const ZplTemplateBody = z.object({ template: z.string().max(4000).nullable() })
const LocationBody = z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) })

// Same payload shapes the frontend's MQTT path produces today
// (PrintCommandPayload in stikka-mqtt's mqtt-client.ts), so the browser-side
// rasterizers don't change. The server decodes to raw bytes once.
const JobBody = z.object({
  node_id: z.string().max(64),
  payload_type: PayloadType,
  payload_encoding: z.enum(['data_url', 'utf8', 'base64_png', 'base64_bytes', 'base64_utf8']),
  payload: z.string().min(1),
  copies: z.number().int().min(1).max(100).default(1),
})

const StatsBody = z.object({ kind: z.string(), node_id: z.string().max(64).optional() })

// Tab and theme ids are short slugs the frontend defines (it ignores unknown
// ones), so the server only checks their shape. 'label' and 'settings' can't
// be hidden: that would lock everyone, the admin included, out of the app.
const Slug = z.string().regex(/^[a-z0-9-]{1,40}$/)
const SlotKeyName = z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,40}$/)
const SettingsBody = z
  .object({
    hidden_tabs: z.array(Slug).max(30),
    hidden_themes: z.array(Slug).max(50),
    default_theme: Slug.nullable(),
    // Header text. Omitted = leave as is, null = back to the APP_* env value.
    title: z.string().trim().min(1).max(60).nullable().optional(),
    subtitle: z.string().trim().max(120).nullable().optional(),
    // Default ZPL template (printers without their own). Omitted = leave as is,
    // null (or empty) = back to APP_ZPL_EXAMPLE or the built-in one.
    zpl_example: z.string().max(4000).nullable().optional(),
    // Colour choices per theme and slot (palette colour ids). Omitted = leave as is.
    theme_colors: z.record(Slug, z.record(SlotKeyName, Slug).refine(r => Object.keys(r).length <= 60)).refine(r => Object.keys(r).length <= 50).optional(),
  })
  .refine(b => !b.hidden_tabs.some(t => t === 'label' || t === 'settings'), { message: 'label and settings tabs cannot be hidden' })
  .refine(b => b.default_theme === null || !b.hidden_themes.includes(b.default_theme), { message: 'default theme cannot be hidden' })

interface SettingsRow {
  hidden_tabs: string[]
  hidden_themes: string[]
  default_theme: string | null
  title: string | null
  subtitle: string | null
  zpl_example: string | null
  theme_colors: Record<string, Record<string, string>>
}

const FONT_EXTENSIONS = new Set(['.ttf', '.otf', '.woff', '.woff2'])

export function decodePayload(encoding: z.infer<typeof JobBody>['payload_encoding'], payload: string): Buffer {
  switch (encoding) {
    case 'utf8':
      return Buffer.from(payload, 'utf8')
    case 'data_url': {
      const comma = payload.indexOf(',')
      if (!payload.startsWith('data:') || comma < 0 || !payload.slice(0, comma).endsWith(';base64')) {
        throw new RangeError('payload is not a base64 data URL')
      }
      return Buffer.from(payload.slice(comma + 1), 'base64')
    }
    default:
      return Buffer.from(payload, 'base64')
  }
}

export async function apiRoutes(app: FastifyInstance, opts: { db: Db; hub: Hub; config: Config; logs: LogBuffer }): Promise<void> {
  const { db, hub, config, logs } = opts
  const fontsDir = path.join(config.DATA_DIR, 'fonts')

  const requireAdmin = async (req: FastifyRequest, reply: FastifyReply) => {
    // A password set in the Settings tab replaces ADMIN_TOKEN.
    const { rows } = await db.query<{ admin_password_hash: string | null }>('select admin_password_hash from app_settings where id = 1')
    const hash = rows[0]?.admin_password_hash
    const token = bearerToken(req.headers.authorization)
    const ok = hash ? token !== null && passwordMatchesHash(token, hash) : adminTokenMatches(req.headers.authorization, config.ADMIN_TOKEN)
    if (!ok) return reply.code(401).send({ error: 'unauthorized' })
  }

  app.get('/api/health', async () => ({ ok: true }))

  const loadSettings = async (): Promise<SettingsRow> => {
    const { rows } = await db.query<SettingsRow>('select hidden_tabs, hidden_themes, default_theme, title, subtitle, zpl_example, theme_colors from app_settings where id = 1')
    return rows[0] ?? { hidden_tabs: [], hidden_themes: [], default_theme: null, title: null, subtitle: null, zpl_example: null, theme_colors: {} }
  }

  // The web app reads its settings from /config.json. Served from env here
  // instead of a file written at deploy time, as GitHub Pages needed.
  app.get('/config.json', async (_req, reply) => {
    const settings = await loadSettings()
    const appSettings = {
      name: settings.title ?? config.APP_NAME,
      subtitle: settings.subtitle ?? config.APP_SUBTITLE,
      zplExample: settings.zpl_example ?? config.APP_ZPL_EXAMPLE,
      zplExampleDefault: config.APP_ZPL_EXAMPLE,
      zplRawEnabled: config.APP_ZPL_RAW_ENABLED,
      textOverlayEnabled: config.APP_TEXT_OVERLAY_ENABLED,
      hiddenTabs: settings.hidden_tabs,
      hiddenThemes: settings.hidden_themes,
      defaultTheme: settings.default_theme,
      themeColors: settings.theme_colors,
    }
    return reply.header('cache-control', 'no-store').send({ mode: 'server', app: appSettings })
  })

  // ── Admin ──────────────────────────────────────────────────────────────

  // Lets the Settings tab check a typed password before showing its controls.
  // Rate-limited so it can't be used to guess ADMIN_TOKEN quickly.
  app.get('/api/admin/check', { preHandler: requireAdmin, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (_req, reply) =>
    reply.code(204).send(),
  )

  app.put('/api/admin/password', { preHandler: requireAdmin, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = z.object({ new_password: z.string().min(12).max(200) }).safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'invalid_request', message: 'The password needs at least 12 characters.' })
    await db.query('update app_settings set admin_password_hash = $1, updated_at = now() where id = 1', [hashPassword(body.data.new_password)])
    return reply.code(204).send()
  })

  app.put('/api/settings', { preHandler: requireAdmin }, async (req, reply) => {
    const body = SettingsBody.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'invalid_request', message: body.error.issues[0]?.message })
    const old = await loadSettings()
    const keep = <T>(v: T | undefined, prev: T): T => (v === undefined ? prev : v)
    // An empty template means "default" too.
    const template = (v: string | null | undefined, prev: string | null): string | null => (v === undefined ? prev : v?.trim() ? v : null)
    await db.query(
      'update app_settings set hidden_tabs = $1, hidden_themes = $2, default_theme = $3, title = $4, subtitle = $5, zpl_example = $6, theme_colors = $7, updated_at = now() where id = 1',
      [body.data.hidden_tabs, body.data.hidden_themes, body.data.default_theme,
        keep(body.data.title, old.title),
        keep(body.data.subtitle, old.subtitle),
        template(body.data.zpl_example, old.zpl_example),
        JSON.stringify(keep(body.data.theme_colors, old.theme_colors))],
    )
    return loadSettings()
  })

  app.get('/api/ws', { websocket: true }, async socket => {
    await hub.attachBrowser(socket)
  })

  // ── Printers ───────────────────────────────────────────────────────────

  app.get('/api/printers', async () => ({ printers: await hub.listPrinters() }))

  // Open to anyone, not just admins: pairing a printer is meant to be
  // self-service from the web app's "Add printer" flow. Rate-limited since
  // each code occupies a slot for PAIRING_CODE_TTL_S either way.
  app.post('/api/pairing-codes', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = PairingBody.safeParse(req.body ?? {})
    if (!body.success) return reply.code(400).send({ error: 'invalid_request' })
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = newPairingCode()
      const { rows } = await db.query<{ expires_at: Date }>(
        `insert into pairing_codes (code, name, expires_at) values ($1, $2, now() + make_interval(secs => $3))
         on conflict (code) do nothing returning expires_at`,
        [code, body.data.name ?? null, config.PAIRING_CODE_TTL_S],
      )
      if (rows[0]) return reply.code(201).send({ code, name: body.data.name ?? null, expires_at: rows[0].expires_at })
    }
    throw new Error('Could not allocate a pairing code')
  })

  app.patch<{ Params: { id: string } }>('/api/printers/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const body = RenameBody.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'invalid_request' })
    try {
      if (!(await hub.renameNode(req.params.id, body.data.name.trim()))) return reply.code(404).send({ error: 'not_found' })
    } catch (err) {
      if (err instanceof NameTakenError) return reply.code(409).send({ error: 'name_taken', message: err.message })
      if (err instanceof RangeError) return reply.code(400).send({ error: 'invalid_name', message: err.message })
      throw err
    }
    return hub.getPrinter(req.params.id)
  })

  app.delete<{ Params: { id: string } }>('/api/printers/:id', { preHandler: requireAdmin }, async (req, reply) => {
    if (!(await hub.revokeNode(req.params.id))) return reply.code(404).send({ error: 'not_found' })
    return reply.code(204).send()
  })

  // The label size lives on the node, so it has to be online to take it.
  app.put<{ Params: { id: string } }>('/api/printers/:id/label', { preHandler: requireAdmin }, async (req, reply) => {
    const body = LabelBody.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'invalid_request' })
    if (!(await hub.getPrinter(req.params.id))) return reply.code(404).send({ error: 'not_found' })
    if (!hub.setNodeLabel(req.params.id, body.data.width, body.data.length)) {
      return reply.code(409).send({ error: 'offline', message: 'The printer is offline; the label size is set on the printer itself.' })
    }
    return reply.code(202).send({ ok: true })
  })

  // An empty or blank template clears it (back to the site's default).
  app.put<{ Params: { id: string } }>('/api/printers/:id/zpl-template', { preHandler: requireAdmin }, async (req, reply) => {
    const body = ZplTemplateBody.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'invalid_request' })
    const template = body.data.template?.trim() ? body.data.template : null
    if (!(await hub.setZplTemplate(req.params.id, template))) return reply.code(404).send({ error: 'not_found' })
    return hub.getPrinter(req.params.id)
  })

  app.put<{ Params: { id: string } }>('/api/printers/:id/location', { preHandler: requireAdmin }, async (req, reply) => {
    const body = LocationBody.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'invalid_request' })
    if (!(await hub.setManualLocation(req.params.id, body.data.lat, body.data.lon))) {
      return reply.code(404).send({ error: 'not_found' })
    }
    return hub.getPrinter(req.params.id)
  })

  app.delete<{ Params: { id: string } }>('/api/printers/:id/location', { preHandler: requireAdmin }, async req => {
    await hub.clearManualLocation(req.params.id)
    return hub.getPrinter(req.params.id)
  })

  // ── Remote firmware updates ────────────────────────────────────────────

  // Admin > Logs. `after` is the `last` of the previous poll.
  app.get<{ Querystring: { after?: string } }>('/api/admin/logs', { preHandler: requireAdmin }, async req => {
    const after = Number(req.query.after ?? 0)
    return logs.since(Number.isFinite(after) && after > 0 ? after : 0)
  })

  app.get('/api/admin/firmware', { preHandler: requireAdmin }, async () => ({ firmware: await listFirmware(config) }))

  // Pushes the image matching the node's build environment (or `env`, for
  // nodes that don't report one yet) to the node, which flashes it and
  // reboots. Progress arrives as printer.updated events on /api/ws.
  app.post<{ Params: { id: string } }>('/api/printers/:id/firmware', { preHandler: requireAdmin }, async (req, reply) => {
    const body = FirmwareBody.safeParse(req.body ?? {})
    if (!body.success) return reply.code(400).send({ error: 'invalid_request' })
    const printer = await hub.getPrinter(req.params.id)
    if (!printer) return reply.code(404).send({ error: 'not_found' })
    if (!printer.online) return reply.code(409).send({ error: 'offline', message: 'The printer is offline.' })
    if (printer.update && ['requested', 'downloading', 'flashing', 'rebooting'].includes(printer.update.status)) {
      const age = printer.update.at ? Date.now() - Date.parse(printer.update.at) : Infinity
      // A stuck update (node vanished mid-way) must not block retries forever.
      if (age < 5 * 60_000) return reply.code(409).send({ error: 'update_in_progress', message: 'An update is already in progress.' })
    }
    const env = printer.firmware_env ?? body.data.env
    if (!env) return reply.code(400).send({ error: 'unknown_env', message: 'This printer does not report its build; choose one.' })
    const image = (await listFirmware(config)).find(i => i.env === env)
    if (!image) return reply.code(404).send({ error: 'no_firmware', message: `No firmware available for "${env}".` })
    const { version, url, sha256, size } = image
    if (!(await hub.startFirmwareUpdate(req.params.id, { version, url, sha256, size }))) {
      return reply.code(409).send({ error: 'offline', message: 'The printer is offline.' })
    }
    return reply.code(202).send(await hub.getPrinter(req.params.id))
  })

  // ── Jobs ───────────────────────────────────────────────────────────────

  app.post('/api/jobs', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = JobBody.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'invalid_request', issues: body.error.issues.slice(0, 5) })
    const printer = await hub.getPrinter(body.data.node_id)
    if (!printer) return reply.code(404).send({ error: 'unknown_printer' })

    let payload: Buffer
    try {
      payload = decodePayload(body.data.payload_encoding, body.data.payload)
    } catch (err) {
      return reply.code(400).send({ error: 'invalid_payload', message: (err as Error).message })
    }
    if (payload.length === 0) return reply.code(400).send({ error: 'invalid_payload' })
    if (payload.length > config.MAX_JOB_BYTES) return reply.code(413).send({ error: 'payload_too_large' })

    const job = await hub.createJob({
      nodeId: body.data.node_id,
      payloadType: body.data.payload_type,
      payload,
      copies: body.data.copies,
    })
    return reply.code(202).send(job)
  })

  app.get<{ Params: { id: string } }>('/api/jobs/:id', async (req, reply) => {
    const job = await hub.getJob(req.params.id)
    return job ?? reply.code(404).send({ error: 'not_found' })
  })

  // ── Stats ──────────────────────────────────────────────────────────────

  app.get('/api/stats', async () => hub.getStats())

  app.delete('/api/stats', { preHandler: requireAdmin }, async (_req, reply) => {
    await hub.resetStats()
    return reply.code(204).send()
  })

  app.post('/api/stats/record', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = StatsBody.safeParse(req.body)
    if (!body.success || !isStatsKind(body.data.kind)) return reply.code(400).send({ error: 'invalid_kind' })
    if (!(await hub.recordPrint(body.data.kind, body.data.node_id))) return reply.code(404).send({ error: 'unknown_printer' })
    return reply.code(204).send()
  })

  // ── Fonts ──────────────────────────────────────────────────────────────

  app.get('/api/fonts', async () => {
    const { rows } = await db.query<{ name: string; file_name: string; uploaded_at: Date }>(
      'select name, file_name, uploaded_at from fonts order by lower(name)',
    )
    return { fonts: rows.map(r => ({ name: r.name, url: `/uploads/fonts/${encodeURIComponent(r.file_name)}`, uploaded_at: r.uploaded_at })) }
  })

  // multipart/form-data with a `file` part; the font name defaults to the
  // file name without extension, or a `name` field sent before the file.
  app.post('/api/fonts', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    let fieldName: string | undefined
    for await (const part of req.parts()) {
      if (part.type === 'field') {
        if (part.fieldname === 'name' && typeof part.value === 'string') fieldName = part.value.trim()
        continue
      }
      const ext = path.extname(part.filename).toLowerCase()
      if (!FONT_EXTENSIONS.has(ext)) {
        part.file.resume()
        return reply.code(400).send({ error: 'unsupported_font_type' })
      }
      const name = (fieldName || path.basename(part.filename, ext)).slice(0, 128)
      const fileName = `${name.replace(/[^\w.-]+/g, '_')}${ext}`
      await mkdir(fontsDir, { recursive: true })
      const tmp = path.join(fontsDir, `.${fileName}.${process.pid}.tmp`)
      await pipeline(part.file, createWriteStream(tmp))
      if (part.file.truncated) {
        await rm(tmp, { force: true })
        return reply.code(413).send({ error: 'font_too_large' })
      }
      await rename(tmp, path.join(fontsDir, fileName))
      await db.query(
        `insert into fonts (name, file_name) values ($1, $2)
         on conflict (name) do update set file_name = excluded.file_name, uploaded_at = now()`,
        [name, fileName],
      )
      hub.broadcast({ type: 'fonts.updated' })
      return reply.code(201).send({ name, url: `/uploads/fonts/${encodeURIComponent(fileName)}` })
    }
    return reply.code(400).send({ error: 'missing_file' })
  })
}
