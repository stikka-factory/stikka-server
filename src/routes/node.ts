// Endpoints the ESP32 nodes talk to: enrollment, the WebSocket, and job
// payload downloads. Everything except enrollment needs the node's token.

import type { FastifyInstance, FastifyRequest } from 'fastify'
import type pg from 'pg'
import { z } from 'zod'
import { hashSecret, newNodeId, newNodeSecret, normalizePairingCode, parseNodeToken, secretMatches } from '../auth.js'
import type { Config } from '../config.js'
import type { Db } from '../db.js'
import { NAME_PATTERN, type Hub } from '../hub.js'

const EnrollBody = z.object({
  code: z.string().max(16),
  chip_id: z.string().max(32).optional(),
  firmware: z.string().max(64).optional(),
  // The name already set on the node. It wins over the pairing code's name
  // and the generated default, so commissioning (AT+name) sticks.
  name: z.string().max(64).optional(),
})

export function wsUrl(publicUrl: string): string {
  const url = new URL('/api/node/ws', publicUrl)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

async function authenticateNode(db: Db, req: FastifyRequest): Promise<string | null> {
  const token = parseNodeToken(req.headers.authorization)
  if (!token) return null
  const { rows } = await db.query<{ secret_hash: string }>('select secret_hash from nodes where id = $1', [token.nodeId])
  const row = rows[0]
  return row && secretMatches(token.secret, row.secret_hash) ? token.nodeId : null
}

export async function nodeRoutes(app: FastifyInstance, opts: { db: Db; hub: Hub; config: Config }): Promise<void> {
  const { db, hub, config } = opts

  app.post(
    '/api/node/enroll',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const body = EnrollBody.safeParse(req.body)
      if (!body.success) return reply.code(400).send({ error: 'invalid_request' })
      const code = normalizePairingCode(body.data.code)
      if (!code) return reply.code(400).send({ error: 'invalid_code' })

      const client = await db.connect()
      try {
        await client.query('begin')
        const { rows: codes } = await client.query<{ name: string | null }>(
          `select name from pairing_codes where code = $1 and used_at is null and expires_at > now() for update`,
          [code],
        )
        const pairing = codes[0]
        if (!pairing) {
          await client.query('rollback')
          return reply.code(403).send({ error: 'invalid_code' })
        }

        const secret = newNodeSecret()
        const chipId = body.data.chip_id ?? null
        const requested = body.data.name?.trim()
        const requestedName = requested && NAME_PATTERN.test(requested) ? requested : null
        let nodeId: string
        let name: string

        // Re-pairing the same board keeps its identity, history and name;
        // only the secret is replaced (the old one stops working).
        const { rows: existing } = chipId
          ? await client.query<{ id: string; name: string }>('select id, name from nodes where chip_id = $1', [chipId])
          : { rows: [] as { id: string; name: string }[] }

        if (existing[0]) {
          nodeId = existing[0].id
          name = existing[0].name
          // A different name on the node (re-commissioned) replaces the old
          // one, unless another printer already has it.
          if (requestedName && requestedName !== name) {
            const { rowCount } = await client.query('select 1 from nodes where lower(name) = lower($1) and id <> $2', [requestedName, nodeId])
            if (!rowCount) {
              name = requestedName
              await client.query('update nodes set name = $2 where id = $1', [nodeId, name])
            }
          }
          await client.query('update nodes set secret_hash = $2, firmware = coalesce($3, firmware) where id = $1', [
            nodeId,
            hashSecret(secret),
            body.data.firmware ?? null,
          ])
          hub.disconnectNode(nodeId, 're-paired')
        } else {
          nodeId = newNodeId()
          const base = requestedName ?? pairing.name ?? `stikka-${(chipId ?? nodeId.slice(-6)).slice(-6).toLowerCase()}`
          name = await freeName(client, base)
          await client.query(
            `insert into nodes (id, name, secret_hash, chip_id, firmware) values ($1, $2, $3, $4, $5)`,
            [nodeId, name, hashSecret(secret), chipId, body.data.firmware ?? null],
          )
        }

        await client.query('update pairing_codes set used_at = now(), node_id = $2 where code = $1', [code, nodeId])
        await client.query('commit')
        req.log.info({ printer: name, nodeId }, `[${name}] enrolled`)
        return { node_id: nodeId, node_secret: secret, name, ws_url: wsUrl(config.PUBLIC_URL) }
      } catch (err) {
        await client.query('rollback').catch(() => {})
        throw err
      } finally {
        client.release()
      }
    },
  )

  app.get(
    '/api/node/ws',
    {
      websocket: true,
      // Runs before the upgrade, so a bad token gets a plain 401.
      preValidation: async (req, reply) => {
        const nodeId = await authenticateNode(db, req)
        if (!nodeId) return reply.code(401).send({ error: 'unauthorized' })
        ;(req as FastifyRequest & { nodeId?: string }).nodeId = nodeId
      },
    },
    async (socket, req) => {
      const nodeId = (req as FastifyRequest & { nodeId?: string }).nodeId!
      await hub.attachNode(nodeId, socket)
    },
  )

  app.get<{ Params: { id: string } }>('/api/node/jobs/:id/payload', async (req, reply) => {
    const nodeId = await authenticateNode(db, req)
    if (!nodeId) return reply.code(401).send({ error: 'unauthorized' })
    const job = await hub.getJobPayload(nodeId, req.params.id)
    if (!job) return reply.code(404).send({ error: 'not_found' })
    return reply
      .header('content-type', job.type === 'image' ? 'image/png' : 'application/octet-stream')
      .header('x-payload-sha256', job.sha256)
      .send(job.payload)
  })
}

// "front-desk" is taken -> "front-desk-2", "front-desk-3", ...
async function freeName(client: pg.PoolClient, base: string): Promise<string> {
  const clean = NAME_PATTERN.test(base) ? base : 'stikka-printer'
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? clean : `${clean.slice(0, 60)}-${n}`
    const { rowCount } = await client.query('select 1 from nodes where lower(name) = lower($1)', [candidate])
    if (!rowCount) return candidate
  }
  throw new Error('No free printer name found')
}
