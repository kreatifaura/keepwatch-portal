import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import type { Config, PortalOrigin } from './config.ts'
import { type DB, audit, tx } from './db.ts'

const SESSION_COOKIE = 'gp_session'
const CHALLENGE_COOKIE = 'gp_challenge'
const IDLE_SECONDS = 12 * 3600
const ABSOLUTE_SECONDS = 7 * 86400
const CHALLENGE_SECONDS = 300
// Outstanding challenges are created before sign-in; cap them so repeated
// option requests cannot grow the database.
export const MAX_CHALLENGES = 50
const USER_ID = new TextEncoder().encode('keepwatch-operator')

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex')
const now = () => Date.now() / 1000

export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)))
}

/** Hostname the request was addressed to (Traefik and Tailscale Serve pass it through). */
export function requestHost(c: Context): string {
  try {
    return new URL(c.req.url).hostname
  } catch {
    return ''
  }
}

/** The configured origin this request belongs to; passkeys are bound to it. */
export function originFor(cfg: Config, c: Context): PortalOrigin | null {
  const host = requestHost(c)
  return cfg.origins.find((o) => o.rpId === host) ?? null
}

function secure(origin: PortalOrigin): boolean {
  return origin.origin.startsWith('https://')
}

function credentialCount(db: DB, rpId?: string): number {
  const row = (
    rpId === undefined
      ? db.prepare('SELECT COUNT(*) AS n FROM credentials').get()
      : db.prepare('SELECT COUNT(*) AS n FROM credentials WHERE rp_id = ?').get(rpId)
  ) as { n: number }
  return Number(row.n)
}

export function currentSession(db: DB, c: Context): { id: string; method: string } | null {
  const token = getCookie(c, SESSION_COOKIE)
  if (!token || token.length > 128) return null
  const id = sha256(token)
  const row = db.prepare('SELECT id, created_at, last_seen, method FROM sessions WHERE id = ?').get(id) as
    | { id: string; created_at: number; last_seen: number; method: string }
    | undefined
  const t = now()
  if (!row || t - row.last_seen > IDLE_SECONDS || t - row.created_at > ABSOLUTE_SECONDS) {
    if (row) db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
    return null
  }
  // A session is valid only on the hostname it was created on.
  if (!row.method.endsWith(`@${requestHost(c)}`)) return null
  db.prepare('UPDATE sessions SET last_seen = ? WHERE id = ?').run(t, id)
  return { id: row.id, method: row.method }
}

function startSession(db: DB, c: Context, origin: PortalOrigin, method: string): void {
  const token = randomBytes(32).toString('base64url')
  const t = now()
  db.prepare('INSERT INTO sessions (id, created_at, last_seen, method) VALUES (?, ?, ?, ?)').run(
    sha256(token),
    t,
    t,
    `${method}@${origin.rpId}`,
  )
  // Host-only cookie: a session on one hostname never applies to another.
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: secure(origin),
    sameSite: 'Strict',
    path: '/',
    maxAge: ABSOLUTE_SECONDS,
  })
}

function saveChallenge(db: DB, c: Context, origin: PortalOrigin, challenge: string, purpose: string): boolean {
  db.prepare('DELETE FROM challenges WHERE expires_at < ?').run(now())
  const open = db.prepare('SELECT COUNT(*) AS n FROM challenges').get() as { n: number }
  if (Number(open.n) >= MAX_CHALLENGES) return false
  const id = randomBytes(18).toString('base64url')
  db.prepare('INSERT INTO challenges (id, challenge, purpose, expires_at) VALUES (?, ?, ?, ?)').run(
    id,
    challenge,
    `${purpose}@${origin.rpId}`,
    now() + CHALLENGE_SECONDS,
  )
  setCookie(c, CHALLENGE_COOKIE, id, {
    httpOnly: true,
    secure: secure(origin),
    sameSite: 'Strict',
    path: '/auth',
    maxAge: CHALLENGE_SECONDS,
  })
  return true
}

/** Single use, bound to purpose and hostname: the row is deleted as it is read. */
function takeChallenge(db: DB, c: Context, origin: PortalOrigin, purpose: string): string | null {
  const id = getCookie(c, CHALLENGE_COOKIE)
  deleteCookie(c, CHALLENGE_COOKIE, { path: '/auth' })
  if (!id) return null
  const row = db.prepare('SELECT challenge, purpose, expires_at FROM challenges WHERE id = ?').get(id) as
    | { challenge: string; purpose: string; expires_at: number }
    | undefined
  db.prepare('DELETE FROM challenges WHERE id = ?').run(id)
  if (!row || row.purpose !== `${purpose}@${origin.rpId}` || row.expires_at < now()) return null
  return row.challenge
}

function newRecoveryCodes(db: DB): string[] {
  const codes = Array.from({ length: 8 }, () => {
    const raw = randomBytes(10).toString('hex').toUpperCase()
    return `${raw.slice(0, 5)}-${raw.slice(5, 10)}-${raw.slice(10, 15)}-${raw.slice(15)}`
  })
  db.prepare('DELETE FROM recovery_codes').run()
  const insert = db.prepare('INSERT INTO recovery_codes (hash, used_at) VALUES (?, NULL)')
  for (const code of codes) insert.run(sha256(code))
  return codes
}

/** Requires a session and a custom header (forces a CORS preflight; SameSite=Strict does the rest). */
export function requireSession(db: DB): MiddlewareHandler {
  return async (c, next) => {
    if (!currentSession(db, c)) return c.json({ error: 'unauthenticated' }, 401)
    if (c.req.method !== 'GET' && c.req.header('x-guardian-request') !== '1') {
      return c.json({ error: 'missing_request_header' }, 403)
    }
    await next()
  }
}

export function authApp(db: DB, cfg: Config) {
  const app = new Hono<{ Variables: { origin: PortalOrigin } }>()

  app.use('*', async (c, next) => {
    const origin = originFor(cfg, c)
    if (!origin) return c.json({ error: 'unknown_host' }, 421)
    if (c.req.method === 'POST' && c.req.header('x-guardian-request') !== '1') {
      return c.json({ error: 'missing_request_header' }, 403)
    }
    c.set('origin', origin)
    await next()
  })

  app.get('/state', (c) => {
    const origin = c.get('origin')
    const here = credentialCount(db, origin.rpId)
    return c.json({
      authenticated: currentSession(db, c) !== null,
      registered: here > 0,
      anyRegistered: credentialCount(db) > 0,
      setupAvailable: here === 0 && Boolean(cfg.SETUP_TOKEN),
      host: origin.rpId,
      timeZone: cfg.DISPLAY_TIMEZONE,
      locale: cfg.DISPLAY_LOCALE,
    })
  })

  // The first passkey on a hostname needs SETUP_TOKEN or a session on that
  // hostname (for example after a recovery-code sign-in). Later ones need a session.
  app.post('/register/options', async (c) => {
    const origin = c.get('origin')
    const body = (await c.req.json().catch(() => ({}))) as { setupToken?: string }
    const session = currentSession(db, c)
    const firstHere = credentialCount(db, origin.rpId) === 0
    const tokenOk =
      firstHere &&
      Boolean(cfg.SETUP_TOKEN) &&
      typeof body.setupToken === 'string' &&
      safeEqual(body.setupToken, cfg.SETUP_TOKEN!)

    if (!session && !tokenOk) {
      audit(db, 'auth.register_denied', origin.rpId)
      return c.json({ error: firstHere ? 'setup_token' : 'unauthenticated' }, firstHere ? 403 : 401)
    }

    const existing = db.prepare('SELECT id, transports FROM credentials WHERE rp_id = ?').all(origin.rpId) as {
      id: string
      transports: string | null
    }[]
    const options = await generateRegistrationOptions({
      rpName: 'Keepwatch Portal',
      rpID: origin.rpId,
      userName: 'operator',
      userDisplayName: 'Keepwatch operator',
      userID: USER_ID,
      attestationType: 'none',
      excludeCredentials: existing.map((e) => ({
        id: e.id,
        transports: e.transports ? (JSON.parse(e.transports) as AuthenticatorTransport[]) : undefined,
      })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    })
    if (!saveChallenge(db, c, origin, options.challenge, session ? 'register' : 'register-setup')) {
      return c.json({ error: 'too_many_challenges' }, 429)
    }
    return c.json(options)
  })

  app.post('/register/verify', async (c) => {
    const origin = c.get('origin')
    const body = (await c.req.json().catch(() => null)) as {
      response?: RegistrationResponseJSON
      label?: string
    } | null
    const session = currentSession(db, c)
    const challenge = takeChallenge(db, c, origin, session ? 'register' : 'register-setup')
    if (!challenge || !body?.response) return c.json({ error: 'challenge' }, 400)

    let verification
    try {
      verification = await verifyRegistrationResponse({
        response: body.response,
        expectedChallenge: challenge,
        expectedOrigin: origin.origin,
        expectedRPID: origin.rpId,
        requireUserVerification: true,
      })
    } catch {
      return c.json({ error: 'verification' }, 400)
    }
    if (!verification.verified) return c.json({ error: 'verification' }, 400)

    const { credential } = verification.registrationInfo
    const label = typeof body.label === 'string' ? body.label.slice(0, 60) : null
    const firstEver = credentialCount(db) === 0
    const codes = tx(db, () => {
      db.prepare(
        'INSERT INTO credentials (id, public_key, counter, transports, label, created_at, rp_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(
        credential.id,
        Buffer.from(credential.publicKey),
        credential.counter,
        JSON.stringify(credential.transports ?? []),
        label,
        now(),
        origin.rpId,
      )
      audit(db, session ? 'auth.passkey_added' : 'auth.setup_passkey', `${origin.rpId}${label ? ` · ${label}` : ''}`)
      return firstEver ? newRecoveryCodes(db) : null
    })
    if (!session) startSession(db, c, origin, 'passkey')
    return c.json({ ok: true, recoveryCodes: codes })
  })

  app.post('/login/options', async (c) => {
    const origin = c.get('origin')
    if (credentialCount(db, origin.rpId) === 0) return c.json({ error: 'not_registered' }, 409)
    const options = await generateAuthenticationOptions({ rpID: origin.rpId, userVerification: 'required' })
    if (!saveChallenge(db, c, origin, options.challenge, 'login')) {
      return c.json({ error: 'too_many_challenges' }, 429)
    }
    return c.json(options)
  })

  app.post('/login/verify', async (c) => {
    const origin = c.get('origin')
    const body = (await c.req.json().catch(() => null)) as { response?: AuthenticationResponseJSON } | null
    const challenge = takeChallenge(db, c, origin, 'login')
    if (!challenge || !body?.response?.id) return c.json({ error: 'challenge' }, 400)

    const row = db
      .prepare('SELECT id, public_key, counter, transports FROM credentials WHERE id = ? AND rp_id = ?')
      .get(body.response.id, origin.rpId) as
      | { id: string; public_key: Uint8Array; counter: number; transports: string | null }
      | undefined
    if (!row) {
      audit(db, 'auth.login_failed', `${origin.rpId} · unknown credential`)
      return c.json({ error: 'verification' }, 401)
    }

    let verification
    try {
      verification = await verifyAuthenticationResponse({
        response: body.response,
        expectedChallenge: challenge,
        expectedOrigin: origin.origin,
        expectedRPID: origin.rpId,
        requireUserVerification: true,
        credential: {
          id: row.id,
          publicKey: new Uint8Array(row.public_key),
          counter: row.counter,
          transports: row.transports ? (JSON.parse(row.transports) as AuthenticatorTransport[]) : undefined,
        },
      })
    } catch {
      audit(db, 'auth.login_failed', `${origin.rpId} · verification error`)
      return c.json({ error: 'verification' }, 401)
    }
    if (!verification.verified) {
      audit(db, 'auth.login_failed', origin.rpId)
      return c.json({ error: 'verification' }, 401)
    }

    db.prepare('UPDATE credentials SET counter = ?, last_used = ? WHERE id = ?').run(
      verification.authenticationInfo.newCounter,
      now(),
      row.id,
    )
    audit(db, 'auth.login', `passkey · ${origin.rpId}`)
    startSession(db, c, origin, 'passkey')
    return c.json({ ok: true })
  })

  app.post('/login/recovery', async (c) => {
    const origin = c.get('origin')
    const body = (await c.req.json().catch(() => null)) as { code?: string } | null
    const code = typeof body?.code === 'string' ? body.code.trim().toUpperCase() : ''
    const used = db
      .prepare('UPDATE recovery_codes SET used_at = ? WHERE hash = ? AND used_at IS NULL')
      .run(now(), sha256(code))
    if (!code || Number(used.changes) !== 1) {
      audit(db, 'auth.recovery_failed', origin.rpId)
      return c.json({ error: 'invalid_code' }, 401)
    }
    audit(db, 'auth.login', `recovery code · ${origin.rpId}`)
    startSession(db, c, origin, 'recovery')
    return c.json({ ok: true })
  })

  app.post('/logout', (c) => {
    const token = getCookie(c, SESSION_COOKIE)
    if (token) db.prepare('DELETE FROM sessions WHERE id = ?').run(sha256(token))
    deleteCookie(c, SESSION_COOKIE, { path: '/' })
    return c.json({ ok: true })
  })

  return app
}
