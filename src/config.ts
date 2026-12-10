import { z } from 'zod'

const boolFlag = z
  .enum(['true', 'false'])
  .transform(v => v === 'true')
  .optional()

export type GeoProviderName = 'beacondb' | 'google'

const Env = z.object({
  PORT: z.coerce.number().int().default(3000),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1),
  // Public base URL nodes and browsers reach the server at, e.g.
  // https://print.example.org. Used to build absolute URLs for nodes.
  PUBLIC_URL: z.string().url().default('http://localhost:3000'),
  // Bearer token for node management (pairing codes, rename, revoke,
  // location). A stopgap until a real admin login exists.
  ADMIN_TOKEN: z.string().min(16),
  DATA_DIR: z.string().default('./data'),
  // Built stikka-mqtt frontend to serve at /. Optional.
  WEB_ROOT: z.string().optional(),
  // Wi-Fi geolocation providers, tried in order until one has a location:
  // none | beacondb | google, or a list such as "beacondb,google".
  GEO_PROVIDER: z
    .string()
    .default('none')
    .transform(v => v.split(',').map(p => p.trim()).filter(Boolean))
    .pipe(z.array(z.enum(['none', 'beacondb', 'google'])))
    .transform(list => list.filter(p => p !== 'none') as GeoProviderName[]),
  GEO_API_KEY: z.string().optional(),
  // Contribute to beaconDB: a Wi-Fi scan from a printer whose location was
  // set by hand (web app pin or AT+location) is submitted with that location.
  BEACONDB_SUBMIT: boolFlag,
  PAIRING_CODE_TTL_S: z.coerce.number().int().positive().default(15 * 60),
  JOB_TTL_S: z.coerce.number().int().positive().default(5 * 60),
  PING_INTERVAL_S: z.coerce.number().int().positive().default(20),
  MAX_JOB_BYTES: z.coerce.number().int().positive().default(8 * 1024 * 1024),
  // Web app settings served as /config.json (the `app` block of stikka-mqtt's
  // StaticModeConfig). Unset ones fall back to the frontend's defaults.
  APP_NAME: z.string().optional(),
  APP_SUBTITLE: z.string().optional(),
  APP_ZPL_EXAMPLE: z.string().optional(),
  APP_ZPL_RAW_ENABLED: boolFlag,
  APP_CABLE_LABEL_ENABLED: boolFlag,
  APP_CABLE_LABEL_ZPL_TEMPLATE: z.string().optional(),
  APP_TEXT_OVERLAY_ENABLED: boolFlag,
})

export type Config = z.infer<typeof Env>

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env)
  if (!parsed.success) {
    const issues = parsed.error.issues.map(i => `  ${i.path.join('.')}: ${i.message}`).join('\n')
    throw new Error(`Invalid environment:\n${issues}`)
  }
  if (parsed.data.GEO_PROVIDER.includes('google') && !parsed.data.GEO_API_KEY) {
    throw new Error('GEO_PROVIDER=google needs GEO_API_KEY')
  }
  return parsed.data
}
