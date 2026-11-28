import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Hono } from 'hono'
import { secureHeaders } from 'hono/secure-headers'
import { serveStatic } from '@hono/node-server/serve-static'
import { apiApp } from './api.ts'
import { authApp, requestHost, requireSession, safeEqual } from './auth.ts'
import type { Config } from './config.ts'
import type { DB } from './db.ts'

/** Hostnames each UI listener answers for: tailnet hosts get their own listener. */
export function listenerHosts(cfg: Config): { public: string[]; tailnet: string[] } {
  const all = cfg.origins.map((o) => o.rpId)
  return {
    public: all.filter((h) => !cfg.TAILSCALE_HOSTS.includes(h)),
    tailnet: all.filter((h) => cfg.TAILSCALE_HOSTS.includes(h)),
  }
}

/**
 * A UI listener: SPA, passkey auth and the read API. No ingest route.
 * `hosts` limits which configured hostnames this listener answers for; a
 * request naming any other hostname is refused before the identity gates.
 */
export function uiApp(
  db: DB,
  cfg: Config,
  runExposure?: () => Promise<unknown>,
  hosts: string[] = cfg.origins.map((o) => o.rpId),
) {
  const app = new Hono()
  const webDir = resolve(cfg.WEB_DIR)

  app.use(
    '*',
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        objectSrc: ["'none'"],
      },
      strictTransportSecurity: 'max-age=31536000; includeSubDomains',
      referrerPolicy: 'no-referrer',
      crossOriginResourcePolicy: 'same-origin',
      permissionsPolicy: { camera: [], microphone: [], geolocation: [] },
    }),
  )

  // Route gates. Traefik/Authentik and Tailscale Serve are the real barriers;
  // these checks make a misconfigured route fail closed instead of open.
  app.use('*', async (c, next) => {
    if (c.req.path === '/healthz') return next()
    const host = requestHost(c)
    if (!hosts.includes(host) || !cfg.origins.some((o) => o.rpId === host)) return c.text('Unknown host', 421)

    if (cfg.AUTHENTIK_HOSTS.includes(host)) {
      const user = c.req.header('x-authentik-username') ?? ''
      if (!user || !safeEqual(user, cfg.AUTHENTIK_USERNAME!)) return c.text('Forbidden', 403)
    }
    if (cfg.TAILSCALE_HOSTS.includes(host) && cfg.TAILSCALE_LOGIN) {
      const login = c.req.header('tailscale-user-login') ?? ''
      if (!login || !safeEqual(login, cfg.TAILSCALE_LOGIN)) return c.text('Forbidden', 403)
    }
    await next()
  })

  app.get('/healthz', (c) => c.json({ ok: true }))
  app.route('/auth', authApp(db, cfg))
  app.use('/api/*', requireSession(db))
  app.route('/api', apiApp(db, cfg, undefined, runExposure))
  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404))

  app.use('/assets/*', serveStatic({ root: webDir }))
  app.get('/manifest.webmanifest', serveStatic({ root: webDir }))
  app.get('/icon.svg', serveStatic({ root: webDir }))

  let indexHtml: string | null = null
  app.get('*', (c) => {
    try {
      indexHtml ??= readFileSync(join(webDir, 'index.html'), 'utf8')
    } catch {
      return c.text('Portal UI not built', 503)
    }
    c.header('cache-control', 'no-store')
    return c.html(indexHtml)
  })

  return app
}
