import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import fastifyMultipart from '@fastify/multipart'
import fastifyRateLimit from '@fastify/rate-limit'
import fastifyStatic from '@fastify/static'
import fastifyWebsocket from '@fastify/websocket'
import Fastify, { type FastifyInstance } from 'fastify'
import type { Config } from './config.js'
import { createDb, migrate, type Db } from './db.js'
import { createBeaconDbSubmitter, createGeolocator, type Geolocator, type GeoSubmitter } from './geolocate.js'
import { Hub } from './hub.js'
import { LogBuffer } from './log-buffer.js'
import { apiRoutes } from './routes/api.js'
import { nodeRoutes } from './routes/node.js'

export interface App {
  app: FastifyInstance
  hub: Hub
  db: Db
  logs: LogBuffer
}

export async function buildApp(
  config: Config,
  overrides: { geolocator?: Geolocator; geoSubmitter?: GeoSubmitter | null; logger?: boolean } = {},
): Promise<App> {
  // Every log line goes to stdout and to the Admin > Logs buffer.
  const logs = new LogBuffer()
  const stream = {
    write(line: string): void {
      process.stdout.write(line)
      logs.write(line)
    },
  }
  const app = Fastify({
    // No pid/hostname (constant inside the container) and no line per HTTP
    // request: printer events are logged by the hub, errors still are.
    logger: (overrides.logger ?? true) ? { base: undefined, stream } : false,
    disableRequestLogging: true,
    // Base64 label images are well past Fastify's 1 MB default.
    bodyLimit: Math.ceil(config.MAX_JOB_BYTES * 1.4) + 64 * 1024,
    trustProxy: true,
  })

  const db = createDb(config.DATABASE_URL)
  await migrate(db)

  const geolocator = overrides.geolocator ?? createGeolocator(config.GEO_PROVIDER, config.GEO_API_KEY)
  const geoSubmitter =
    overrides.geoSubmitter !== undefined ? overrides.geoSubmitter : config.BEACONDB_SUBMIT ? createBeaconDbSubmitter() : null
  const hub = new Hub(db, config, geolocator, app.log, geoSubmitter)

  await app.register(fastifyRateLimit, { global: false })
  await app.register(fastifyWebsocket, { options: { maxPayload: 256 * 1024 } })
  await app.register(fastifyMultipart, { limits: { fileSize: 5 * 1024 * 1024, files: 1 } })

  const fontsDir = path.resolve(config.DATA_DIR, 'fonts')
  await mkdir(fontsDir, { recursive: true })
  await app.register(fastifyStatic, { root: fontsDir, prefix: '/uploads/fonts/', decorateReply: false })
  await app.register(nodeRoutes, { db, hub, config })
  await app.register(apiRoutes, { db, hub, config, logs })
  // Registered last: the web app's catch-all must not shadow /api or /config.json.
  if (config.WEB_ROOT) {
    await app.register(fastifyStatic, { root: path.resolve(config.WEB_ROOT), prefix: '/', wildcard: true })
  }

  hub.start()
  app.addHook('onClose', async () => {
    await hub.stop()
    await db.end()
  })

  return { app, hub, db, logs }
}
