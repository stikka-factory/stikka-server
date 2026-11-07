import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto'

// Pairing codes are typed by hand into the node's setup wizard, so they use
// an alphabet without look-alikes (no 0/O, 1/I/L) and are shown as XXX-XXX.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

export function newPairingCode(): string {
  let code = ''
  for (let i = 0; i < 6; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return `${code.slice(0, 3)}-${code.slice(3)}`
}

// Accepts what a person might type: lower case, missing dash, spaces.
export function normalizePairingCode(input: string): string | null {
  const raw = input.toUpperCase().replace(/[\s-]/g, '')
  if (raw.length !== 6) return null
  for (const ch of raw) if (!CODE_ALPHABET.includes(ch)) return null
  return `${raw.slice(0, 3)}-${raw.slice(3)}`
}

export function newNodeId(): string {
  return `node_${randomBytes(8).toString('hex')}`
}

export function newJobId(): string {
  return `job_${randomBytes(8).toString('hex')}`
}

// Node secrets are 256 random bits, so a fast hash is enough: there is
// nothing to brute-force, unlike a human password. Only the hash is stored.
export function newNodeSecret(): string {
  return randomBytes(32).toString('base64url')
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex')
}

export function secretMatches(secret: string, storedHash: string): boolean {
  const a = Buffer.from(hashSecret(secret), 'hex')
  const b = Buffer.from(storedHash, 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}

// Node credentials travel as "Authorization: Bearer <node_id>.<secret>".
export function parseNodeToken(header: string | undefined): { nodeId: string; secret: string } | null {
  if (!header?.startsWith('Bearer ')) return null
  const token = header.slice('Bearer '.length).trim()
  const dot = token.indexOf('.')
  if (dot <= 0 || dot === token.length - 1) return null
  return { nodeId: token.slice(0, dot), secret: token.slice(dot + 1) }
}

// Admin passwords chosen in the Settings tab are stored as scrypt hashes.
export function hashPassword(password: string): string {
  const salt = randomBytes(16)
  return `scrypt$${salt.toString('hex')}$${scryptSync(password, salt, 32).toString('hex')}`
}

export function passwordMatchesHash(password: string, stored: string): boolean {
  const [kind, saltHex, hashHex] = stored.split('$')
  if (kind !== 'scrypt' || !saltHex || !hashHex) return false
  const expected = Buffer.from(hashHex, 'hex')
  const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length)
  return timingSafeEqual(actual, expected)
}

export function bearerToken(header: string | undefined): string | null {
  return header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : null
}

export function adminTokenMatches(header: string | undefined, adminToken: string): boolean {
  if (!header?.startsWith('Bearer ')) return false
  const a = Buffer.from(header.slice('Bearer '.length).trim())
  const b = Buffer.from(adminToken)
  return a.length === b.length && timingSafeEqual(a, b)
}
