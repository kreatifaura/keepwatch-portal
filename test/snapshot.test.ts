import { describe, expect, it } from 'vitest'
import { verifyEnvelope } from '../server/snapshot.ts'
import { FIXTURE_NOW, fixtureConfig, fixtureEnvelope, payload, signer } from './helpers.ts'

const opts = (cfg: ReturnType<typeof fixtureConfig>, now = FIXTURE_NOW) => ({
  key: cfg.feedKey,
  keyId: cfg.feedKeyId,
  hostId: cfg.FEED_HOST_ID,
  now,
  maxSkew: 120,
})

describe('verifyEnvelope with an envelope produced by the Python feed', () => {
  const cfg = fixtureConfig()

  it('accepts the real feed output', () => {
    const result = verifyEnvelope(fixtureEnvelope(), opts(cfg))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.snapshot.host_id).toBe('example-host')
    expect(result.snapshot.live.cpu).toBe(23)
    expect(result.snapshot.config.traffic?.client_attribution_enabled).toBe(false)
    expect((result.snapshot.views.traffic as { active: Record<string, unknown> }).active['4xx']).toBeTruthy()
  })

  it('rejects a single flipped payload byte', () => {
    const env = JSON.parse(fixtureEnvelope())
    const bytes = Buffer.from(env.payload, 'base64')
    bytes[10] = bytes[10]! ^ 1
    env.payload = bytes.toString('base64')
    const result = verifyEnvelope(JSON.stringify(env), opts(cfg))
    expect(result).toMatchObject({ ok: false, reason: 'signature' })
  })

  it('rejects a stale snapshot', () => {
    expect(verifyEnvelope(fixtureEnvelope(), opts(cfg, FIXTURE_NOW + 121))).toMatchObject({
      ok: false,
      status: 409,
      reason: 'stale',
    })
  })

  it('rejects a different key', () => {
    const other = signer()
    expect(verifyEnvelope(fixtureEnvelope(), opts(other.cfg))).toMatchObject({ ok: false, reason: 'unknown_key' })
  })
})

describe('verifyEnvelope edge cases', () => {
  const s = signer()
  const o = { key: s.cfg.feedKey, keyId: s.cfg.feedKeyId, hostId: 'example-host', now: 1000, maxSkew: 120 }

  it('rejects malformed JSON and wrong schema', () => {
    expect(verifyEnvelope('not json', o)).toMatchObject({ ok: false, reason: 'malformed' })
    expect(verifyEnvelope('{"schema":"x"}', o)).toMatchObject({ ok: false, reason: 'malformed' })
  })

  it('rejects another host', () => {
    expect(verifyEnvelope(s.envelope(payload(1, 1000, { host_id: 'other' })), o)).toMatchObject({
      ok: false,
      reason: 'host',
    })
  })

  it('rejects payloads that fail the schema even when signed', () => {
    expect(verifyEnvelope(s.envelope({ ...payload(1, 1000), live: { cpu: 'high' } }), o)).toMatchObject({
      ok: false,
      reason: 'schema',
    })
  })

  it('rejects oversized bodies before parsing', () => {
    expect(verifyEnvelope('x'.repeat(2 * 1024 * 1024 + 1), o)).toMatchObject({ ok: false, status: 413 })
  })
})
