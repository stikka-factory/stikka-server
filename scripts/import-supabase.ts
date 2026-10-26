// One-off import of fonts and print stats from the old Supabase project
// (stikka-mqtt's supabase/schema.sql). Printers are not imported: they
// re-enroll with a pairing code when they get the new firmware.
//
//   SUPABASE_URL=https://xyz.supabase.co SUPABASE_ANON_KEY=... \
//   DATABASE_URL=postgres://... DATA_DIR=./data npm run import-supabase
//
// Safe to re-run: fonts are upserted by name, stats are overwritten.

import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createDb, migrate } from '../src/db.js'

const { SUPABASE_URL, SUPABASE_ANON_KEY, DATABASE_URL, DATA_DIR = './data' } = process.env
if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !DATABASE_URL) {
  console.error('Set SUPABASE_URL, SUPABASE_ANON_KEY and DATABASE_URL')
  process.exit(1)
}

const headers = { apikey: SUPABASE_ANON_KEY, authorization: `Bearer ${SUPABASE_ANON_KEY}` }

async function rest<T>(table: string): Promise<T[]> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?select=*`, { headers })
  if (!res.ok) throw new Error(`Supabase ${table}: HTTP ${res.status} ${await res.text()}`)
  return (await res.json()) as T[]
}

const db = createDb(DATABASE_URL)
await migrate(db)

const STATS_FIELDS = [
  'printed_total',
  'printed_cats',
  'printed_dogs',
  'printed_dinos',
  'printed_uploaded_images',
  'printed_webcam_images',
  'printed_without_image',
] as const

const [stats] = await rest<Record<string, number>>('print_stats')
if (stats) {
  await db.query(
    `update print_stats set ${STATS_FIELDS.map((f, i) => `${f} = $${i + 1}`).join(', ')}, updated_at = now() where id = 1`,
    STATS_FIELDS.map(f => stats[f] ?? 0),
  )
  console.log(`Imported stats: ${stats.printed_total ?? 0} prints in total`)
}

const fonts = await rest<{ name: string; font_url: string }>('fonts')
const fontsDir = path.join(DATA_DIR, 'fonts')
await mkdir(fontsDir, { recursive: true })
for (const font of fonts) {
  const res = await fetch(font.font_url)
  if (!res.ok) {
    console.warn(`Skipping font "${font.name}": HTTP ${res.status}`)
    continue
  }
  const ext = path.extname(new URL(font.font_url).pathname).toLowerCase() || '.ttf'
  const fileName = `${font.name.replace(/[^\w.-]+/g, '_')}${ext}`
  await writeFile(path.join(fontsDir, fileName), Buffer.from(await res.arrayBuffer()))
  await db.query(
    `insert into fonts (name, file_name) values ($1, $2)
     on conflict (name) do update set file_name = excluded.file_name, uploaded_at = now()`,
    [font.name, fileName],
  )
  console.log(`Imported font "${font.name}"`)
}

await db.end()
console.log('Done')
