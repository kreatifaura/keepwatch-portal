import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Config } from './config.ts'
import type { DB } from './db.ts'
import { publish } from './events.ts'
import { clientIp, ipAllowed } from './net.ts'
import { MAX_ENVELOPE, verifyEnvelope } from './snapshot.ts'
import { acceptSnapshot } from './store.ts'

/** The ingest listener. Served on its own port; it exposes nothing else. */
export function ingestApp(db: DB, cfg: Config, clock: () => number = () => Date.now() / 1000) {
  const app = new Hono()

  app.get('/healthz', (c) => c.json({ ok: true }))

  app.post(
    '/ingest',
    bodyLimit({
      maxSize: MAX_ENVELOPE,
      onError: (c) => c.json({ accepted: false, reason: 'too_large' }, 413),
    }),
    async (c) => {
      const ip = clientIp(c, cfg.TRUST_PROXY)
      if (!ipAllowed(ip, cfg.INGEST_ALLOWED_IPS)) {
        return c.json({ accepted: false, reason: 'forbidden' }, 403)
      }

      const body = await c.req.text()
      const now = clock()
      const result = verifyEnvelope(body, {
        key: cfg.feedKey,
        keyId: cfg.feedKeyId,
        hostId: cfg.FEED_HOST_ID,
        now,
        maxSkew: cfg.MAX_CLOCK_SKEW_SECONDS,
      })

      if (!result.ok) {
        console.warn(`ingest: rejected (${result.reason})`)
        return c.json({ accepted: false, reason: result.reason }, result.status)
      }

      const stored = acceptSnapshot(db, result.snapshot, result.raw, now)
      if (stored.status === 'duplicate') return c.json({ accepted: false, reason: 'duplicate' }, 200)
      if (stored.status === 'replay') return c.json({ accepted: false, reason: 'replay' }, 409)

      publish({ type: 'snapshot', seq: stored.seq })
      return c.json({ accepted: true, seq: stored.seq, proposals: [] })
    },
  )

  app.notFound((c) => c.json({ error: 'not_found' }, 404))
  return app
}
