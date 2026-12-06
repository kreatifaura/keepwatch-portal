import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { Config } from './config.ts'
import { type DB, audit } from './db.ts'
import { subscribe } from './events.ts'
import { latestSnapshot, series } from './store.ts'
import { watchState } from './watch.ts'
import { inventoryHosts, loadProbes, probesEnabled, selectHosts } from './exposure.ts'
import { kvGet } from './db.ts'

const METRICS = new Set(['cpu', 'memory', 'disk', 'swap', 'rx', 'tx', 'errors'])

export function apiApp(
  db: DB,
  cfg: Config,
  clock: () => number = () => Date.now() / 1000,
  runExposure?: () => Promise<unknown>,
) {
  const app = new Hono()
  let manualRunAt = 0
  let running = false

  app.get('/exposure', (c) => {
    const last = Number(kvGet(db, 'probe.last_run') ?? '')
    return c.json({
      enabled: probesEnabled(cfg),
      intervalSeconds: cfg.PROBE_INTERVAL_SECONDS,
      lastRun: Number.isFinite(last) && last > 0 ? last : null,
      running,
      hosts: selectHosts(cfg, inventoryHosts(db)),
      authHosts: cfg.PROBE_AUTH_HOSTS,
      publicHosts: cfg.PROBE_PUBLIC_HOSTS,
      results: loadProbes(db),
    })
  })

  // Re-run the outside-in checks now. Read-only towards the monitored host; at most once a minute.
  app.post('/exposure/run', async (c) => {
    if (!runExposure || !probesEnabled(cfg)) return c.json({ error: 'probes_disabled' }, 409)
    const now = clock()
    if (running || now - manualRunAt < 60) return c.json({ error: 'too_soon' }, 429)
    manualRunAt = now
    running = true
    audit(db, 'exposure.run')
    runExposure()
      .catch(() => console.warn('exposure: run failed'))
      .finally(() => {
        running = false
      })
    return c.json({ started: true }, 202)
  })

  app.get('/latest', (c) => {
    const latest = latestSnapshot(db)
    const now = clock()
    const watch = watchState(db, cfg)
    if (!latest) return c.json({ snapshot: null, watch, now })
    const age = now - latest.snapshot.generated_at
    return c.json({
      now,
      seq: latest.seq,
      receivedAt: latest.received_at,
      age,
      stale: age > cfg.WATCH_SILENCE_SECONDS,
      keyId: cfg.feedKeyId,
      hostId: cfg.FEED_HOST_ID,
      watch,
      snapshot: latest.snapshot,
    })
  })

  app.get('/metrics', (c) => {
    const names = (c.req.query('names') ?? '').split(',').filter((n) => METRICS.has(n))
    const hours = Math.min(Math.max(Number(c.req.query('hours') ?? 24) || 24, 1), 24 * 90)
    const now = clock()
    const since = now - hours * 3600
    const result: Record<string, { t: number; v: number }[]> = {}
    for (const name of names) result[name] = series(db, `live.${name}`, since, now)
    return c.json({ hours, since, now, series: result })
  })

  app.get('/incidents', (c) => {
    const status = c.req.query('status')
    const where = status === 'all' ? '' : 'WHERE i.closed_at IS NULL'
    const needsReview = status === 'needs-review'
      ? "AND NOT EXISTS (SELECT 1 FROM incident_notes n WHERE n.incident_id = i.id AND n.kind = 'ack')"
      : ''
    const rows = db
      .prepare(
        `SELECT i.*, (SELECT COUNT(*) FROM incident_notes n WHERE n.incident_id = i.id AND n.kind = 'ack') AS acks
         FROM incidents i ${where} ${needsReview}
         ORDER BY COALESCE(closed_at, 9e18) DESC, opened_at DESC LIMIT 200`,
      )
      .all()
    return c.json({ incidents: rows })
  })

  app.get('/incidents/:id', (c) => {
    const id = Number(c.req.param('id'))
    const incident = db.prepare('SELECT * FROM incidents WHERE id = ?').get(id)
    if (!incident) return c.json({ error: 'not_found' }, 404)
    const notes = db
      .prepare('SELECT * FROM incident_notes WHERE incident_id = ? ORDER BY created_at, id')
      .all(id)
    return c.json({ incident, notes })
  })

  app.post('/incidents/:id/notes', async (c) => {
    const id = Number(c.req.param('id'))
    const body = (await c.req.json().catch(() => null)) as { kind?: string; text?: string } | null
    const kind = body?.kind === 'ack' ? 'ack' : 'note'
    const text = typeof body?.text === 'string' ? body.text.trim().slice(0, 2000) : ''
    if (kind === 'note' && !text) return c.json({ error: 'empty' }, 400)
    if (!db.prepare('SELECT id FROM incidents WHERE id = ?').get(id)) return c.json({ error: 'not_found' }, 404)
    const result = db.prepare(
      `INSERT INTO incident_notes (incident_id, created_at, kind, text)
       SELECT ?, ?, ?, ?
       WHERE ? = 'note' OR NOT EXISTS (
         SELECT 1 FROM incident_notes WHERE incident_id = ? AND kind = 'ack'
       )`,
    ).run(id, clock(), kind, kind === 'note' ? text : '', kind, id)
    if (result.changes) audit(db, `incident.${kind}`, `#${id}`)
    return c.json({ ok: true })
  })

  app.get('/audit', (c) =>
    c.json({ entries: db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 200').all() }),
  )

  app.get('/events', (c) =>
    streamSSE(c, async (stream) => {
      const unsubscribe = subscribe((event) => {
        void stream.writeSSE({ event: event.type, data: JSON.stringify(event) })
      })
      stream.onAbort(unsubscribe)
      while (!stream.aborted) {
        await stream.writeSSE({ event: 'ping', data: '{}' })
        await stream.sleep(25_000)
      }
      unsubscribe()
    }),
  )

  return app
}
