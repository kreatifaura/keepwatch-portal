import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { displayTime, loadConfig } from '../server/config.ts'
import { MAX_CHALLENGES } from '../server/auth.ts'
import { listenerHosts, uiApp } from '../server/ui.ts'
import { memoryDb, signer } from './helpers.ts'

const PUBLIC = 'https://portal.example.test'
const TAILNET = 'https://portal-host.tailnet.example.ts.net'
const TOKEN = 'a-very-long-setup-token-value-123'
const BASE = { 'x-guardian-request': '1', 'content-type': 'application/json' }
const VIA_AUTHENTIK = { ...BASE, 'x-authentik-username': 'operator' }
const VIA_TAILSCALE = { ...BASE, 'tailscale-user-login': 'operator@example.test' }

const cfg = signer({
  SETUP_TOKEN: TOKEN,
  AUTHENTIK_HOSTS: 'portal.example.test',
  AUTHENTIK_USERNAME: 'operator',
  TAILSCALE_HOSTS: 'portal-host.tailnet.example.ts.net',
  TAILSCALE_LOGIN: 'operator@example.test',
}).cfg

const request = (app: ReturnType<typeof uiApp>, url: string, headers: Record<string, string>, body?: unknown) =>
  app.request(url, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) })

describe('route gates', () => {
  it('refuses hostnames that are not configured', async () => {
    const res = await request(uiApp(memoryDb(), cfg), 'https://evil.example/auth/state', VIA_AUTHENTIK)
    expect(res.status).toBe(421)
  })

  it('requires the Authentik user on the public hostname', async () => {
    const app = uiApp(memoryDb(), cfg)
    expect((await request(app, `${PUBLIC}/auth/state`, BASE)).status).toBe(403)
    expect((await request(app, `${PUBLIC}/auth/state`, { ...BASE, 'x-authentik-username': 'someone' })).status).toBe(403)
    expect((await request(app, `${PUBLIC}/auth/state`, VIA_AUTHENTIK)).status).toBe(200)
  })

  it('requires the Tailscale login on the break-glass hostname', async () => {
    const app = uiApp(memoryDb(), cfg)
    expect((await request(app, `${TAILNET}/auth/state`, BASE)).status).toBe(403)
    expect((await request(app, `${TAILNET}/auth/state`, VIA_TAILSCALE)).status).toBe(200)
  })

  it('does not let an Authentik header open the tailnet hostname', async () => {
    const app = uiApp(memoryDb(), cfg)
    expect((await request(app, `${TAILNET}/auth/state`, VIA_AUTHENTIK)).status).toBe(403)
  })

  it('serves health checks without gates', async () => {
    expect((await uiApp(memoryDb(), cfg).request('http://127.0.0.1/healthz')).status).toBe(200)
  })
})

describe('passkeys per hostname', () => {
  it('reports registration state for the requested hostname', async () => {
    const db = memoryDb()
    db.prepare(
      "INSERT INTO credentials (id, public_key, counter, transports, created_at, rp_id) VALUES ('c1', x'00', 0, '[]', 0, 'portal.example.test')",
    ).run()
    const app = uiApp(db, cfg)
    const pub = await (await request(app, `${PUBLIC}/auth/state`, VIA_AUTHENTIK)).json()
    const tail = await (await request(app, `${TAILNET}/auth/state`, VIA_TAILSCALE)).json()
    expect(pub).toMatchObject({ registered: true, anyRegistered: true, host: 'portal.example.test' })
    expect(tail).toMatchObject({ registered: false, anyRegistered: true, setupAvailable: true })
  })

  it('issues registration options bound to the requested hostname', async () => {
    const app = uiApp(memoryDb(), cfg)
    const res = await request(app, `${TAILNET}/auth/register/options`, VIA_TAILSCALE, { setupToken: TOKEN })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { rp: { id: string } }
    expect(body.rp.id).toBe('portal-host.tailnet.example.ts.net')
    expect(res.headers.get('set-cookie')).toMatch(/gp_challenge=.*HttpOnly.*Secure.*SameSite=Strict/i)
  })

  it('refuses setup without the token, and once the hostname has a passkey', async () => {
    const db = memoryDb()
    const app = uiApp(db, cfg)
    expect((await request(app, `${PUBLIC}/auth/register/options`, VIA_AUTHENTIK, { setupToken: 'wrong' })).status).toBe(403)
    db.prepare(
      "INSERT INTO credentials (id, public_key, counter, transports, created_at, rp_id) VALUES ('c1', x'00', 0, '[]', 0, 'portal.example.test')",
    ).run()
    expect((await request(app, `${PUBLIC}/auth/register/options`, VIA_AUTHENTIK, { setupToken: TOKEN })).status).toBe(401)
  })

  it('offers login only where a passkey exists', async () => {
    const db = memoryDb()
    db.prepare(
      "INSERT INTO credentials (id, public_key, counter, transports, created_at, rp_id) VALUES ('c1', x'00', 0, '[]', 0, 'portal.example.test')",
    ).run()
    const app = uiApp(db, cfg)
    const pub = await request(app, `${PUBLIC}/auth/login/options`, VIA_AUTHENTIK, {})
    expect(pub.status).toBe(200)
    expect(((await pub.json()) as { rpId: string }).rpId).toBe('portal.example.test')
    expect((await request(app, `${TAILNET}/auth/login/options`, VIA_TAILSCALE, {})).status).toBe(409)
  })

  it('does not accept a session from another hostname', async () => {
    const db = memoryDb()
    const { createHash } = await import('node:crypto')
    db.prepare('INSERT INTO sessions (id, created_at, last_seen, method) VALUES (?, ?, ?, ?)').run(
      createHash('sha256').update('tok').digest('hex'),
      Date.now() / 1000,
      Date.now() / 1000,
      'passkey@portal.example.test',
    )
    const app = uiApp(db, cfg)
    const cookie = { cookie: 'gp_session=tok' }
    expect((await request(app, `${PUBLIC}/api/latest`, { ...VIA_AUTHENTIK, ...cookie })).status).toBe(200)
    expect((await request(app, `${TAILNET}/api/latest`, { ...VIA_TAILSCALE, ...cookie })).status).toBe(401)
  })
})

describe('UI listener basics', () => {
  it('requires a session for the API and has no ingest route', async () => {
    const app = uiApp(memoryDb(), cfg)
    expect((await request(app, `${PUBLIC}/api/latest`, VIA_AUTHENTIK)).status).toBe(401)
    expect((await request(app, `${PUBLIC}/ingest`, VIA_AUTHENTIK, {})).status).not.toBe(200)
  })

  it('rejects POSTs without the custom request header', async () => {
    const app = uiApp(memoryDb(), cfg)
    const res = await request(app, `${PUBLIC}/auth/login/recovery`, { 'content-type': 'application/json', 'x-authentik-username': 'operator' }, { code: 'X' })
    expect(res.status).toBe(403)
  })

  it('rejects unknown recovery codes', async () => {
    const res = await request(uiApp(memoryDb(), cfg), `${PUBLIC}/auth/login/recovery`, VIA_AUTHENTIK, { code: 'NOT-A-CODE' })
    expect(res.status).toBe(401)
  })

  it('sends strict security headers', async () => {
    const res = await request(uiApp(memoryDb(), cfg), `${PUBLIC}/auth/state`, VIA_AUTHENTIK)
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(res.headers.get('strict-transport-security')).toContain('max-age=31536000')
  })
})

describe('configuration', () => {
  const base = { FEED_PUBLIC_KEY: cfg.FEED_PUBLIC_KEY, FEED_HOST_ID: 'example-host' }

  it('rejects plain http origins other than localhost', () => {
    expect(() => loadConfig({ ...base, PORTAL_ORIGINS: 'http://portal.example.test' })).toThrow(/https/)
    expect(() => loadConfig({ ...base, PORTAL_ORIGINS: 'http://localhost:3000' })).not.toThrow()
  })

  it('requires gate hosts to be portal origins and Authentik to name a user', () => {
    expect(() => loadConfig({ ...base, PORTAL_ORIGINS: PUBLIC, AUTHENTIK_HOSTS: 'other.example' })).toThrow(/not in PORTAL_ORIGINS/)
    expect(() => loadConfig({ ...base, PORTAL_ORIGINS: PUBLIC, AUTHENTIK_HOSTS: 'portal.example.test' })).toThrow(/AUTHENTIK_USERNAME/)
  })

  it('validates and applies the display time zone', () => {
    expect(() => loadConfig({ ...base, PORTAL_ORIGINS: PUBLIC, DISPLAY_TIMEZONE: 'Mars/Base' })).toThrow(/DISPLAY_TIMEZONE/)
    const cfg = loadConfig({ ...base, PORTAL_ORIGINS: PUBLIC, DISPLAY_TIMEZONE: 'Asia/Singapore', DISPLAY_LOCALE: 'en-SG' })
    expect(displayTime(0, cfg)).toContain('SGT')
    expect(loadConfig({ ...base, PORTAL_ORIGINS: PUBLIC }).DISPLAY_TIMEZONE).toBe('UTC')
  })
})

describe('separate listeners per route', () => {
  it('splits configured hostnames between the public and tailnet listeners', () => {
    expect(listenerHosts(cfg)).toEqual({
      public: ['portal.example.test'],
      tailnet: ['portal-host.tailnet.example.ts.net'],
    })
  })

  it('refuses the other route’s hostname even with forged identity headers', async () => {
    const hosts = listenerHosts(cfg)
    const publicApp = uiApp(memoryDb(), cfg, undefined, hosts.public)
    const tailnetApp = uiApp(memoryDb(), cfg, undefined, hosts.tailnet)
    const forged = { ...VIA_AUTHENTIK, ...VIA_TAILSCALE }
    expect((await request(publicApp, `${TAILNET}/auth/state`, forged)).status).toBe(421)
    expect((await request(tailnetApp, `${PUBLIC}/auth/state`, forged)).status).toBe(421)
    expect((await request(publicApp, `${PUBLIC}/auth/state`, VIA_AUTHENTIK)).status).toBe(200)
    expect((await request(tailnetApp, `${TAILNET}/auth/state`, VIA_TAILSCALE)).status).toBe(200)
  })

  it('requires TAILSCALE_LOGIN with TAILSCALE_HOSTS and distinct ports', () => {
    expect(() => signer({ TAILSCALE_HOSTS: 'portal-host.tailnet.example.ts.net' })).toThrow(/TAILSCALE_LOGIN/)
    expect(() =>
      signer({
        TAILSCALE_HOSTS: 'portal-host.tailnet.example.ts.net',
        TAILSCALE_LOGIN: 'operator@example.test',
        TAILNET_PORT: '3000',
      }),
    ).toThrow(/TAILNET_PORT/)
  })

  it('does not trust X-Real-Ip unless TRUST_PROXY is set', () => {
    const pem = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString()
    expect(loadConfig({ FEED_PUBLIC_KEY: pem, FEED_HOST_ID: 'example-host', PORTAL_ORIGINS: PUBLIC }).TRUST_PROXY).toBe(false)
  })
})

describe('challenge cap', () => {
  it('refuses new sign-in challenges once too many are outstanding', async () => {
    const db = memoryDb()
    db.prepare('INSERT INTO credentials (id, public_key, counter, transports, label, created_at, rp_id) VALUES (?, ?, 0, ?, NULL, 0, ?)').run(
      'cred',
      Buffer.from([1]),
      '[]',
      'portal.example.test',
    )
    const app = uiApp(db, cfg)
    for (let i = 0; i < MAX_CHALLENGES; i++) {
      expect((await request(app, `${PUBLIC}/auth/login/options`, VIA_AUTHENTIK, {})).status).toBe(200)
    }
    expect((await request(app, `${PUBLIC}/auth/login/options`, VIA_AUTHENTIK, {})).status).toBe(429)
    db.prepare('UPDATE challenges SET expires_at = 0').run()
    expect((await request(app, `${PUBLIC}/auth/login/options`, VIA_AUTHENTIK, {})).status).toBe(200)
  })
})
