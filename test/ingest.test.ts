import { describe, expect, it } from 'vitest'
import { kvGet } from '../server/db.ts'
import { ingestApp } from '../server/ingest.ts'
import { latestSnapshot, series } from '../server/store.ts'
import { FIXTURE_NOW, fixtureConfig, fixtureEnvelope, memoryDb, payload, signer } from './helpers.ts'

const FROM = { 'x-real-ip': '198.51.100.10', 'content-type': 'application/json' }

function post(app: ReturnType<typeof ingestApp>, body: string, headers: Record<string, string> = FROM) {
  return app.request('/ingest', { method: 'POST', body, headers })
}

describe('ingest', () => {
  it('accepts the Python feed envelope and stores it', async () => {
    const db = memoryDb()
    const app = ingestApp(db, fixtureConfig(), () => FIXTURE_NOW)
    const res = await post(app, fixtureEnvelope())
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ accepted: true, proposals: [] })
    expect(latestSnapshot(db)?.snapshot.live.cpu).toBe(23)
    expect(series(db, 'live.cpu', FIXTURE_NOW - 60, FIXTURE_NOW)).toHaveLength(1)
    const incidents = db.prepare('SELECT source, key, level, peak FROM incidents').all()
    expect(incidents).toEqual([{ source: 'traffic', key: '4xx', level: 'warning', peak: 168 }])
  })

  it('answers a resend as duplicate and an older seq as replay', async () => {
    const db = memoryDb()
    const app = ingestApp(db, fixtureConfig(), () => FIXTURE_NOW)
    await post(app, fixtureEnvelope())
    const again = await post(app, fixtureEnvelope())
    expect(again.status).toBe(200)
    expect(await again.json()).toEqual({ accepted: false, reason: 'duplicate' })

    const s = signer()
    const db2 = memoryDb()
    const app2 = ingestApp(db2, s.cfg, () => 1000)
    await post(app2, s.envelope(payload(5, 1000)))
    const replay = await post(app2, s.envelope(payload(4, 1000)))
    expect(replay.status).toBe(409)
    expect(kvGet(db2, 'last_seq')).toBe('5')
  })

  it('refuses sources outside the allowlist, before any parsing', async () => {
    const db = memoryDb()
    const app = ingestApp(db, fixtureConfig(), () => FIXTURE_NOW)
    const res = await post(app, fixtureEnvelope(), { 'x-real-ip': '203.0.113.9' })
    expect(res.status).toBe(403)
    const missing = await post(app, fixtureEnvelope(), {})
    expect(missing.status).toBe(403)
    expect(latestSnapshot(db)).toBeNull()
  })

  it('does not echo payload content in rejections', async () => {
    const app = ingestApp(memoryDb(), fixtureConfig(), () => FIXTURE_NOW + 500)
    const res = await post(app, fixtureEnvelope())
    expect(await res.text()).toBe('{"accepted":false,"reason":"stale"}')
  })

  it('opens, updates and closes incidents from readable views only', async () => {
    const s = signer()
    const db = memoryDb()
    let now = 1000
    const app = ingestApp(db, s.cfg, () => now)
    const active = (peak: number, level = 'warning') => ({
      security: { state: 'AVAILABLE', active: { cpu: { level, peak, first_observed: 990 } } },
      traffic: { state: 'AVAILABLE', active: {} },
    })

    await post(app, s.envelope(payload(1, now, { views: active(75) })))
    now = 1030
    await post(app, s.envelope(payload(2, now, { views: active(95, 'critical') })))
    now = 1060
    // Unreadable view: incident must stay open.
    await post(app, s.envelope(payload(3, now, { views: { security: { state: 'MISSING', active: {} } } })))
    let row = db.prepare('SELECT * FROM incidents').get() as Record<string, unknown>
    expect(row).toMatchObject({ level: 'critical', peak: 95, opened_at: 990, closed_at: null })

    now = 1090
    await post(app, s.envelope(payload(4, now)))
    row = db.prepare('SELECT * FROM incidents').get() as Record<string, unknown>
    expect(row.closed_at).toBe(1090)
  })

  it('exposes only /ingest and /healthz', async () => {
    const app = ingestApp(memoryDb(), fixtureConfig())
    expect((await app.request('/api/latest')).status).toBe(404)
    expect((await app.request('/healthz')).status).toBe(200)
  })
})
