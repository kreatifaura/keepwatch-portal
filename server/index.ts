import { serve } from '@hono/node-server'
import { loadConfig } from './config.ts'
import { openDb } from './db.ts'
import { ingestApp } from './ingest.ts'
import { prune } from './store.ts'
import { listenerHosts, uiApp } from './ui.ts'
import { checkWatch, telegramSender } from './watch.ts'
import { probesEnabled, runProbes } from './exposure.ts'

const cfg = loadConfig()
const db = openDb(cfg.DATA_DIR)
const startedAt = Date.now() / 1000

if (cfg.INGEST_ALLOWED_IPS.length === 0) {
  console.error('INGEST_ALLOWED_IPS is empty; every snapshot will be refused.')
}
if (!cfg.WATCH_TELEGRAM_BOT_TOKEN || !cfg.WATCH_TELEGRAM_CHAT_ID) {
  console.warn('Dead-man watch has no Telegram credentials; it will only log.')
}

const send = telegramSender(cfg)
let probing: Promise<unknown> | null = null
const exposure = () => {
  probing ??= runProbes(db, cfg, send).finally(() => {
    probing = null
  })
  return probing
}

const hosts = listenerHosts(cfg)
serve({ fetch: uiApp(db, cfg, exposure, hosts.public).fetch, port: cfg.UI_PORT, hostname: '0.0.0.0' })
if (hosts.tailnet.length) {
  serve({ fetch: uiApp(db, cfg, exposure, hosts.tailnet).fetch, port: cfg.TAILNET_PORT, hostname: '0.0.0.0' })
}
serve({ fetch: ingestApp(db, cfg).fetch, port: cfg.INGEST_PORT, hostname: '0.0.0.0' })
console.log(
  `Keepwatch Portal: UI :${cfg.UI_PORT}${hosts.tailnet.length ? `, tailnet UI :${cfg.TAILNET_PORT}` : ''}, ingest :${cfg.INGEST_PORT}, feed key ${cfg.feedKeyId}`,
)
if (cfg.SETUP_TOKEN && cfg.origins.every((o) => (db.prepare('SELECT COUNT(*) AS n FROM credentials WHERE rp_id = ?').get(o.rpId) as { n: number }).n > 0)) {
  console.warn('SETUP_TOKEN is set but every address has a passkey; remove it and redeploy.')
}

setInterval(() => {
  checkWatch(db, cfg, send, Date.now() / 1000, startedAt).catch(() => console.warn('watch: check failed'))
}, 15_000)

if (probesEnabled(cfg)) {
  const tick = () => exposure().catch(() => console.warn('exposure: run failed'))
  setTimeout(tick, 30_000)
  setInterval(tick, cfg.PROBE_INTERVAL_SECONDS * 1000)
} else {
  console.log('Exposure checks off: set PROBE_HOSTS or PROBE_DOMAINS to enable them.')
}

setInterval(() => {
  try {
    prune(db, Date.now() / 1000, cfg.SNAPSHOT_RETENTION_HOURS, cfg.METRIC_RETENTION_DAYS)
  } catch {
    console.warn('prune failed')
  }
}, 15 * 60_000)

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    db.close()
    process.exit(0)
  })
}
