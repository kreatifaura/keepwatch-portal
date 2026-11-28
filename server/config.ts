import { createPublicKey, createHash, type KeyObject } from 'node:crypto'
import { z } from 'zod'

const csv = z
  .string()
  .default('')
  .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean))

function validZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

function validLocale(locale: string): boolean {
  try {
    return Intl.DateTimeFormat.supportedLocalesOf([locale]).length === 1
  } catch {
    return false
  }
}

/** A timestamp in the configured zone, with the zone's short name. */
export function displayTime(epoch: number, cfg: Pick<Config, 'DISPLAY_TIMEZONE' | 'DISPLAY_LOCALE'>): string {
  return new Date(epoch * 1000).toLocaleString(cfg.DISPLAY_LOCALE, {
    timeZone: cfg.DISPLAY_TIMEZONE,
    hour12: false,
    timeZoneName: 'short',
  })
}

const lowerCsv = csv.transform((v) => v.map((s) => s.toLowerCase().replace(/\.$/, '')))

const schema = z.object({
  NODE_ENV: z.string().default('production'),
  UI_PORT: z.coerce.number().int().default(3000),
  // Separate listener for TAILSCALE_HOSTS (Tailscale Serve), so a request
  // that reaches one listener cannot claim the other route's hostname.
  TAILNET_PORT: z.coerce.number().int().default(3002),
  INGEST_PORT: z.coerce.number().int().default(3001),
  DATA_DIR: z.string().default('/data'),
  WEB_DIR: z.string().default('dist/web'),

  FEED_PUBLIC_KEY: z.string().min(1),
  FEED_HOST_ID: z.string().regex(/^[a-z0-9-]{1,32}$/),
  INGEST_ALLOWED_IPS: csv,
  TRUST_PROXY: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  MAX_CLOCK_SKEW_SECONDS: z.coerce.number().int().min(10).max(600).default(120),

  WATCH_TELEGRAM_BOT_TOKEN: z.string().optional(),
  WATCH_TELEGRAM_CHAT_ID: z.string().optional(),
  WATCH_SILENCE_SECONDS: z.coerce.number().int().min(60).default(180),

  // Every hostname the UI is served on. Each gets its own passkeys (WebAuthn
  // binds a passkey to one hostname).
  PORTAL_ORIGINS: csv,
  // Hostnames that must arrive through Authentik forward auth, and the user.
  AUTHENTIK_HOSTS: csv,
  AUTHENTIK_USERNAME: z.string().min(1).optional(),
  // Hostnames served by Tailscale Serve, and optionally the expected login.
  TAILSCALE_HOSTS: csv,
  TAILSCALE_LOGIN: z.string().min(1).optional(),
  SETUP_TOKEN: z.string().min(24).optional(),

  // How times are shown in the UI and watch messages (IANA zone, BCP 47 locale).
  DISPLAY_TIMEZONE: z.string().default('UTC').refine(validZone, 'DISPLAY_TIMEZONE must be an IANA time zone, e.g. Europe/Berlin'),
  DISPLAY_LOCALE: z.string().default('en-GB').refine(validLocale, 'DISPLAY_LOCALE must be a locale, e.g. en-GB'),

  // Outside-in exposure checks from the portal host. Hostnames to probe, and
  // domains whose hostnames from the snapshot's router inventory may be probed.
  PROBE_HOSTS: lowerCsv,
  PROBE_DOMAINS: lowerCsv,
  // Hostnames that count as a sign-in page, and hostnames meant to be public.
  PROBE_AUTH_HOSTS: lowerCsv,
  PROBE_PUBLIC_HOSTS: lowerCsv,
  PROBE_INTERVAL_SECONDS: z.coerce.number().int().min(60).max(86400).default(600),

  SNAPSHOT_RETENTION_HOURS: z.coerce.number().int().min(1).default(48),
  METRIC_RETENTION_DAYS: z.coerce.number().int().min(1).default(90),
})

export interface PortalOrigin {
  origin: string
  rpId: string
}

export type Config = z.infer<typeof schema> & {
  feedKey: KeyObject
  feedKeyId: string
  origins: PortalOrigin[]
}

function parseOrigins(values: string[]): PortalOrigin[] {
  return values.map((value) => {
    const url = new URL(value)
    const local = url.hostname === 'localhost'
    if (url.protocol !== 'https:' && !local) throw new Error(`PORTAL_ORIGINS must be https: ${value}`)
    if (url.pathname !== '/' || url.search || url.hash) throw new Error(`PORTAL_ORIGINS must be bare origins: ${value}`)
    return { origin: url.origin, rpId: url.hostname }
  })
}

export function loadFeedKey(value: string): KeyObject {
  const text = value.trim()
  if (text.includes('BEGIN')) return createPublicKey(text.replace(/\\n/g, '\n'))
  const decoded = Buffer.from(text, 'base64')
  const asText = decoded.toString('utf8')
  if (asText.includes('BEGIN')) return createPublicKey(asText)
  return createPublicKey({ key: decoded, format: 'der', type: 'spki' })
}

export function keyIdOf(key: KeyObject): string {
  const der = key.export({ type: 'spki', format: 'der' })
  return createHash('sha256').update(der).digest('hex').slice(0, 16)
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env)
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ')
    throw new Error(`Invalid configuration: ${fields}`)
  }
  const feedKey = loadFeedKey(parsed.data.FEED_PUBLIC_KEY)
  if (feedKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('FEED_PUBLIC_KEY must be an Ed25519 public key')
  }
  const origins = parseOrigins(parsed.data.PORTAL_ORIGINS)
  if (origins.length === 0) throw new Error('Invalid configuration: PORTAL_ORIGINS')
  const hosts = new Set(origins.map((o) => o.rpId))
  for (const h of [...parsed.data.AUTHENTIK_HOSTS, ...parsed.data.TAILSCALE_HOSTS]) {
    if (!hosts.has(h)) throw new Error(`Gate host ${h} is not in PORTAL_ORIGINS`)
  }
  if (parsed.data.AUTHENTIK_HOSTS.length && !parsed.data.AUTHENTIK_USERNAME) {
    throw new Error('Invalid configuration: AUTHENTIK_USERNAME is required with AUTHENTIK_HOSTS')
  }
  if (parsed.data.TAILSCALE_HOSTS.length && !parsed.data.TAILSCALE_LOGIN) {
    throw new Error('Invalid configuration: TAILSCALE_LOGIN is required with TAILSCALE_HOSTS')
  }
  for (const h of parsed.data.TAILSCALE_HOSTS) {
    if (parsed.data.AUTHENTIK_HOSTS.includes(h)) throw new Error(`Gate host ${h} is in both AUTHENTIK_HOSTS and TAILSCALE_HOSTS`)
  }
  if (parsed.data.TAILSCALE_HOSTS.length && parsed.data.TAILNET_PORT === parsed.data.UI_PORT) {
    throw new Error('Invalid configuration: TAILNET_PORT must differ from UI_PORT')
  }
  return { ...parsed.data, feedKey, feedKeyId: keyIdOf(feedKey), origins }
}
