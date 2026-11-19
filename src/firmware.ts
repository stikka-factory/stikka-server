// The firmware images this server can push to nodes. They are the build
// output of stikka-esp32's scripts/build-firmware.sh, vendored under the web
// app's firmware/ directory (frontend/public/firmware, served at /firmware):
//
//   firmware/index.json            { default, environments: [{ env, ... }] }
//   firmware/<env>/manifest.json   { version, ... }
//   firmware/<env>/firmware.bin    the application image
//
// A node reports the environment it was built from (hello.firmware_env), and
// is offered that environment's image over its public URL.

import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { Config } from './config.js'

export interface FirmwareImage {
  env: string
  version: string
  size: number
  sha256: string
  url: string
  is_default: boolean
}

const ENV_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/

// firmware.bin is a megabyte or more: hash it once per file change.
const hashes = new Map<string, { mtimeMs: number; size: number; sha256: string }>()

async function describe(file: string): Promise<{ size: number; sha256: string } | null> {
  let info
  try {
    info = await stat(file)
  } catch {
    return null
  }
  const cached = hashes.get(file)
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached
  const sha256 = createHash('sha256').update(await readFile(file)).digest('hex')
  const entry = { mtimeMs: info.mtimeMs, size: info.size, sha256 }
  hashes.set(file, entry)
  return entry
}

export async function listFirmware(config: Config): Promise<FirmwareImage[]> {
  if (!config.WEB_ROOT) return []
  const root = path.resolve(config.WEB_ROOT, 'firmware')
  let index: { default?: string; environments?: { env?: unknown }[] }
  try {
    index = JSON.parse(await readFile(path.join(root, 'index.json'), 'utf8'))
  } catch {
    return []
  }
  const images: FirmwareImage[] = []
  for (const entry of index.environments ?? []) {
    const env = entry.env
    if (typeof env !== 'string' || !ENV_PATTERN.test(env)) continue
    let version = ''
    try {
      version = String(JSON.parse(await readFile(path.join(root, env, 'manifest.json'), 'utf8')).version ?? '')
    } catch {
      continue
    }
    const bin = await describe(path.join(root, env, 'firmware.bin'))
    if (!bin || !version) continue
    images.push({
      env,
      version,
      size: bin.size,
      sha256: bin.sha256,
      url: new URL(`/firmware/${encodeURIComponent(env)}/firmware.bin`, config.PUBLIC_URL).toString(),
      is_default: env === index.default,
    })
  }
  return images
}
