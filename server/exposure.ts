import { lookup as dnsLookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { BlockList, isIP, type LookupFunction } from 'node:net'
import type { PeerCertificate, TLSSocket } from 'node:tls'
import { checkServerIdentity } from 'node:tls'
import type { Config } from './config.ts'
import { displayTime } from './config.ts'
import { type DB, audit, kvGet, kvSet } from './db.ts'
import { latestSnapshot } from './store.ts'
import type { Sender } from './watch.ts'

/**
 * Outside-in checks of the monitored host's public hostnames, from the portal
 * host. Each probe is one GET / over HTTPS and one over HTTP, never following
 * redirects, so it sees what an anonymous visitor sees. Nothing is changed.
 */

export type Access =
  | 'SIGN_IN' // redirected to a sign-in page, or asks for credentials
  | 'OPEN' // answers 2xx without signing in
  | 'REDIRECT' // redirects somewhere that is not a known sign-in page
  | 'FORBIDDEN' // 403
  | 'NOT_FOUND' // 404: often a DNS record with no router behind it
  | 'ERROR' // 5xx
  | 'UNREACHABLE' // no TCP/TLS connection
  | 'NO_DNS' // name does not resolve
  | 'REFUSED' // resolves to a private address; not probed

export interface ProbeResult {
  host: string
  checkedAt: number
  address: string | null
  access: Access
  expectedOpen: boolean
  status: number | null
  location: string | null
  signInVia: string | null
  cert: {
    validTo: number | null
    daysLeft: number | null
    issuer: string | null
    matchesHost: boolean
    trusted: boolean
    error: string | null
  } | null
  tls: string | null
  httpRedirectsToHttps: boolean | null
  error: string | null
}

const TIMEOUT_MS = 10_000
const SIGN_IN_PATHS = ['/outpost.goauthentik.io/', '/application/o/authorize', '/if/flow/', '/flows/', '/auth/resource/', '/auth/login']
const HOST_NAME = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/

export function probesEnabled(cfg: Config): boolean {
  return cfg.PROBE_HOSTS.length > 0 || cfg.PROBE_DOMAINS.length > 0
}

// Special-purpose ranges (IANA IPv4/IPv6 special registries) that are never
// probed: private, loopback, link-local, CGNAT, benchmarking, 6to4 relay,
// multicast, reserved, and IPv6 transition prefixes that can embed an IPv4
// address (NAT64, 6to4, Teredo, IPv4-mapped and IPv4-compatible).
// Documentation ranges are not routable, so they are left out.
// Separate lists: Node matches IPv4 checks against IPv4-mapped IPv6 subnets.
const NOT_PUBLIC_V4 = new BlockList()
const NOT_PUBLIC_V6 = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) NOT_PUBLIC_V4.addSubnet(net, bits, 'ipv4')
for (const [net, bits] of [
  ['::', 96], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64],
  ['2001::', 23], ['2002::', 16], ['fc00::', 7], ['fe80::', 10],
  ['fec0::', 10], ['ff00::', 8],
] as const) NOT_PUBLIC_V6.addSubnet(net, bits, 'ipv6')

/** Is this address on the public internet (not private, loopback, link-local, CGNAT, ...)? */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip)
  if (family === 4) return !NOT_PUBLIC_V4.check(ip, 'ipv4')
  if (family === 6) return !NOT_PUBLIC_V6.check(ip, 'ipv6')
  return false
}

function underDomain(host: string, domains: string[]): boolean {
  return domains.some((d) => host === d || host.endsWith('.' + d))
}

/**
 * Hostnames to probe: PROBE_HOSTS, plus hostnames from the snapshot's router
 * inventory that fall under PROBE_DOMAINS. Snapshot names never widen the
 * domain allowlist.
 */
export function selectHosts(cfg: Config, inventory: string[]): string[] {
  const names = new Set<string>()
  for (const h of cfg.PROBE_HOSTS) names.add(h.toLowerCase())
  for (const h of inventory) {
    const name = h.toLowerCase()
    if (HOST_NAME.test(name) && underDomain(name, cfg.PROBE_DOMAINS)) names.add(name)
  }
  return [...names].filter((h) => HOST_NAME.test(h)).sort().slice(0, 200)
}

/** Hostnames in the snapshot's `routers` view, if Keepwatch sends one. */
export function inventoryHosts(db: DB): string[] {
  const routers = (latestSnapshot(db)?.snapshot.views as Record<string, unknown> | undefined)?.routers as
    | { routers?: { hosts?: unknown }[] }
    | undefined
  const result: string[] = []
  for (const r of Array.isArray(routers?.routers) ? routers.routers : []) {
    if (Array.isArray(r?.hosts)) for (const h of r.hosts) if (typeof h === 'string') result.push(h)
  }
  return result
}

export function classify(
  host: string,
  status: number | null,
  location: string | null,
  authenticate: string | null,
  authHosts: string[],
): { access: Access; signInVia: string | null } {
  if (status == null) return { access: 'UNREACHABLE', signInVia: null }
  if (status === 401) return { access: 'SIGN_IN', signInVia: authenticate ? authenticate.split(' ')[0]!.toLowerCase() : 'http-401' }
  if (status >= 300 && status < 400 && location) {
    let target: URL | null = null
    try {
      target = new URL(location, `https://${host}/`)
    } catch {
      target = null
    }
    if (target) {
      const toAuthHost = authHosts.includes(target.hostname.toLowerCase())
      const toSignInPath = SIGN_IN_PATHS.some((p) => target!.pathname.startsWith(p))
      if (toAuthHost || toSignInPath) return { access: 'SIGN_IN', signInVia: target.hostname }
    }
    return { access: 'REDIRECT', signInVia: null }
  }
  if (status >= 200 && status < 300) return { access: 'OPEN', signInVia: null }
  if (status === 403) return { access: 'FORBIDDEN', signInVia: null }
  if (status === 404) return { access: 'NOT_FOUND', signInVia: null }
  if (status >= 500) return { access: 'ERROR', signInVia: null }
  return { access: 'REDIRECT', signInVia: null }
}

function pinned(address: string): LookupFunction {
  const family = isIP(address)
  return ((_host: string, options: unknown, callback?: unknown) => {
    const cb = (typeof options === 'function' ? options : callback) as (...a: unknown[]) => void
    const all = typeof options === 'object' && options !== null && (options as { all?: boolean }).all
    if (all) cb(null, [{ address, family }])
    else cb(null, address, family)
  }) as LookupFunction
}

function certTime(value: string | undefined): number | null {
  if (!value) return null
  const t = Date.parse(value)
  return Number.isFinite(t) ? t / 1000 : null
}

interface RawResponse {
  status: number
  location: string | null
  authenticate: string | null
  cert: PeerCertificate | null
  tls: string | null
  trusted: boolean
  trustError: string | null
}

function request(
  module: typeof http | typeof https,
  host: string,
  address: string,
  port: number,
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = module.request(
      {
        host,
        port,
        path: '/',
        method: 'GET',
        lookup: pinned(address),
        servername: host,
        rejectUnauthorized: false,
        agent: false,
        timeout: TIMEOUT_MS,
        headers: { 'user-agent': 'guardian-portal-exposure-check', accept: '*/*' },
      } as https.RequestOptions,
      (res) => {
        const socket = res.socket as TLSSocket
        const tlsSocket = typeof socket.getPeerCertificate === 'function' ? socket : null
        const header = (name: string) => {
          const v = res.headers[name]
          return typeof v === 'string' ? v.slice(0, 2048) : Array.isArray(v) ? String(v[0]).slice(0, 2048) : null
        }
        resolve({
          status: res.statusCode ?? 0,
          location: header('location'),
          authenticate: header('www-authenticate'),
          cert: tlsSocket ? tlsSocket.getPeerCertificate() : null,
          tls: tlsSocket ? tlsSocket.getProtocol() : null,
          trusted: tlsSocket ? tlsSocket.authorized : false,
          trustError: tlsSocket && !tlsSocket.authorized ? String(tlsSocket.authorizationError ?? 'untrusted') : null,
        })
        res.destroy()
      },
    )
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.end()
  })
}

export interface ProbeDeps {
  resolve: (host: string) => Promise<string[]>
  allowPrivate?: boolean
  now: () => number
  httpsPort?: number
  httpPort?: number
}

export const realDeps: ProbeDeps = {
  resolve: async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address),
  now: () => Date.now() / 1000,
}

export async function probe(host: string, cfg: Config, deps: ProbeDeps = realDeps): Promise<ProbeResult> {
  const now = deps.now()
  const base: ProbeResult = {
    host,
    checkedAt: now,
    address: null,
    access: 'UNREACHABLE',
    expectedOpen: cfg.PROBE_PUBLIC_HOSTS.includes(host),
    status: null,
    location: null,
    signInVia: null,
    cert: null,
    tls: null,
    httpRedirectsToHttps: null,
    error: null,
  }
  let addresses: string[]
  try {
    addresses = await deps.resolve(host)
  } catch {
    return { ...base, access: 'NO_DNS', error: 'name does not resolve' }
  }
  if (!addresses.length) return { ...base, access: 'NO_DNS', error: 'name does not resolve' }
  if (!deps.allowPrivate && addresses.some((a) => !isPublicAddress(a))) {
    return { ...base, access: 'REFUSED', error: 'resolves to a private address; not probed' }
  }
  const address = addresses.find((a) => isIP(a) === 4) ?? addresses[0]!
  const result: ProbeResult = { ...base, address }

  try {
    const res = await request(https, host, address, deps.httpsPort ?? 443)
    const { access, signInVia } = classify(host, res.status, res.location, res.authenticate, cfg.PROBE_AUTH_HOSTS)
    const validTo = certTime(res.cert?.valid_to)
    let matchesHost = false
    if (res.cert && Object.keys(res.cert).length) {
      matchesHost = checkServerIdentity(host, res.cert) === undefined
    }
    Object.assign(result, {
      access,
      signInVia,
      status: res.status,
      location: res.location,
      tls: res.tls,
      cert: res.cert && Object.keys(res.cert).length
        ? {
            validTo,
            daysLeft: validTo == null ? null : Math.floor((validTo - now) / 86400),
            issuer: (res.cert.issuer?.O || res.cert.issuer?.CN || null) as string | null,
            matchesHost,
            trusted: res.trusted && matchesHost,
            error: res.trustError,
          }
        : null,
    })
  } catch (err) {
    result.access = 'UNREACHABLE'
    result.error = err instanceof Error && err.message === 'timeout' ? 'timed out' : 'connection failed'
  }

  try {
    const plain = await request(http, host, address, deps.httpPort ?? 80)
    const to = plain.location ? new URL(plain.location, `http://${host}/`) : null
    result.httpRedirectsToHttps = plain.status >= 300 && plain.status < 400 && to?.protocol === 'https:'
  } catch {
    result.httpRedirectsToHttps = null
  }
  return result
}

// --- storage and alerts -------------------------------------------------------

export function saveProbe(db: DB, result: ProbeResult): void {
  db.prepare('INSERT INTO probes (host, checked_at, result) VALUES (?, ?, ?) ON CONFLICT(host) DO UPDATE SET checked_at = excluded.checked_at, result = excluded.result').run(
    result.host,
    result.checkedAt,
    JSON.stringify(result),
  )
}

export function loadProbes(db: DB): ProbeResult[] {
  const rows = db.prepare('SELECT result FROM probes ORDER BY host').all() as { result: string }[]
  return rows.map((r) => JSON.parse(r.result) as ProbeResult)
}

export function forgetOthers(db: DB, keep: string[]): void {
  const rows = db.prepare('SELECT host FROM probes').all() as { host: string }[]
  for (const { host } of rows) if (!keep.includes(host)) db.prepare('DELETE FROM probes WHERE host = ?').run(host)
}

export const CERT_WARN_DAYS = 14

/** Telegram messages for changes that need the operator. Each fires once per state. */
export async function alertOn(db: DB, cfg: Config, send: Sender, result: ProbeResult): Promise<void> {
  const openKey = `probe.open.${result.host}`
  const unexpectedOpen = result.access === 'OPEN' && !result.expectedOpen
  if (unexpectedOpen && kvGet(db, openKey) !== '1') {
    const ok = await send(
      `🔓 Keepwatch Portal — ${result.host} answers without sign-in (HTTP ${result.status}) as of ${displayTime(result.checkedAt, cfg)}.\nIf it is public or has its own login, add it to PROBE_PUBLIC_HOSTS.`,
    )
    if (ok) {
      kvSet(db, openKey, '1')
      audit(db, 'exposure.open', result.host)
    }
  } else if (!unexpectedOpen && kvGet(db, openKey) === '1' && result.access !== 'UNREACHABLE') {
    const ok = await send(`🔒 Keepwatch Portal — ${result.host} asks for sign-in again (${result.access.toLowerCase().replace('_', ' ')}).`)
    if (ok) kvSet(db, openKey, '0')
  }

  const cert = result.cert
  if (cert?.validTo != null && cert.daysLeft != null && cert.daysLeft < CERT_WARN_DAYS) {
    const certKey = `probe.cert.${result.host}.${Math.round(cert.validTo)}`
    if (kvGet(db, certKey) !== '1') {
      const ok = await send(
        `📜 Keepwatch Portal — the certificate for ${result.host} expires in ${Math.max(cert.daysLeft, 0)} days (${displayTime(cert.validTo, cfg)}).`,
      )
      if (ok) {
        kvSet(db, certKey, '1')
        audit(db, 'exposure.cert', result.host)
      }
    }
  }
}

export async function runProbes(
  db: DB,
  cfg: Config,
  send: Sender,
  deps: ProbeDeps = realDeps,
): Promise<ProbeResult[]> {
  const hosts = selectHosts(cfg, inventoryHosts(db))
  const results: ProbeResult[] = []
  // A few at a time, so one slow host does not hold up the rest.
  for (let i = 0; i < hosts.length; i += 4) {
    const batch = await Promise.all(hosts.slice(i, i + 4).map((h) => probe(h, cfg, deps)))
    for (const result of batch) {
      saveProbe(db, result)
      await alertOn(db, cfg, send, result).catch(() => console.warn('exposure: alert failed'))
      results.push(result)
    }
  }
  forgetOthers(db, hosts)
  kvSet(db, 'probe.last_run', String(deps.now()))
  return results
}
