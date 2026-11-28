import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { alertOn, classify, isPublicAddress, loadProbes, probe, runProbes, selectHosts, type ProbeResult } from '../server/exposure.ts'
import { memoryDb, signer } from './helpers.ts'

const cfg = signer({
  PROBE_HOSTS: 'App.Example.com,bad_name',
  PROBE_DOMAINS: 'example.com',
  PROBE_AUTH_HOSTS: 'auth.example.com',
  PROBE_PUBLIC_HOSTS: 'www.example.com',
}).cfg

describe('which hosts are probed', () => {
  it('takes configured hosts and inventory hosts under the allowed domains only', () => {
    const hosts = selectHosts(cfg, ['portal.example.com', 'example.com', 'evil.example.net', 'notexample.com', 'x.example.com.evil.org'])
    expect(hosts).toEqual(['app.example.com', 'example.com', 'portal.example.com'])
  })

  it('never probes private addresses', () => {
    for (const ip of ['10.1.2.3', '127.0.0.1', '172.20.1.18', '192.168.1.1', '169.254.1.1', '100.100.1.2', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) {
      expect(isPublicAddress(ip)).toBe(false)
    }
    for (const ip of ['198.51.100.7', '8.8.8.8', '2001:4860::8888']) expect(isPublicAddress(ip)).toBe(true)
    // IPv6 forms that embed or route to IPv4, and other special ranges.
    for (const ip of ['64:ff9b::a00:1', '2002:a00:1::1', '2001:0:a00:1::1', '::a00:1', '192.0.0.8', '198.18.0.1', '240.0.0.1', 'fec0::1', '100::1', 'not-an-ip']) {
      expect(isPublicAddress(ip)).toBe(false)
    }
  })

  it('refuses a host that resolves to a private address', async () => {
    const result = await probe('app.example.com', cfg, { resolve: async () => ['10.0.0.5'], now: () => 1000 })
    expect(result.access).toBe('REFUSED')
  })

  it('reports names that do not resolve', async () => {
    const result = await probe('app.example.com', cfg, {
      resolve: async () => {
        throw new Error('ENOTFOUND')
      },
      now: () => 1000,
    })
    expect(result.access).toBe('NO_DNS')
  })
})

describe('classifying the anonymous response', () => {
  const auth = ['auth.example.com']
  it.each([
    [302, 'https://auth.example.com/application/o/authorize/?x=1', null, 'SIGN_IN'],
    [302, '/outpost.goauthentik.io/start?rd=/', null, 'SIGN_IN'],
    [307, 'https://pangolin.example.com/auth/resource/abc', null, 'SIGN_IN'],
    [302, 'https://login.example.org/flows/-/default/authentication/?next=/', null, 'SIGN_IN'],
    [401, null, 'Basic realm="x"', 'SIGN_IN'],
    [200, null, null, 'OPEN'],
    [301, 'https://other.example.org/', null, 'REDIRECT'],
    [403, null, null, 'FORBIDDEN'],
    [404, null, null, 'NOT_FOUND'],
    [502, null, null, 'ERROR'],
    [null, null, null, 'UNREACHABLE'],
  ] as const)('%s %s → %s', (status, location, authenticate, expected) => {
    expect(classify('app.example.com', status, location, authenticate, auth).access).toBe(expected)
  })
})

describe('probing a server', () => {
  let server: http.Server
  let port = 0
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      res.writeHead(301, { location: `https://${req.headers.host}/` })
      res.end()
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    port = (server.address() as AddressInfo).port
  })
  afterAll(() => new Promise<void>((r) => server.close(() => r())))

  it('sees a plain-HTTP redirect to HTTPS and an HTTPS failure', async () => {
    const result = await probe('app.example.com', cfg, {
      resolve: async () => ['127.0.0.1'],
      allowPrivate: true,
      now: () => 1000,
      httpsPort: port, // speaks plain HTTP, so TLS fails
      httpPort: port,
    })
    expect(result.httpRedirectsToHttps).toBe(true)
    expect(result.access).toBe('UNREACHABLE')
    expect(result.address).toBe('127.0.0.1')
  })

  it('stores one row per host and drops hosts no longer probed', async () => {
    const db = memoryDb()
    db.prepare("INSERT INTO probes (host, checked_at, result) VALUES ('gone.example.com', 1, '{}')").run()
    const deps = { resolve: async () => ['10.0.0.1'], now: () => 2000 }
    await runProbes(db, cfg, async () => true, deps)
    expect(loadProbes(db).map((r) => r.host)).toEqual(['app.example.com'])
  })
})

describe('alerts', () => {
  const result = (over: Partial<ProbeResult>): ProbeResult => ({
    host: 'app.example.com', checkedAt: 1000, address: '198.51.100.7', access: 'SIGN_IN', expectedOpen: false,
    status: 302, location: null, signInVia: 'auth.example.com', cert: null, tls: 'TLSv1.3', httpRedirectsToHttps: true, error: null,
    ...over,
  })

  it('alerts once when a host opens without sign-in, and once when it closes again', async () => {
    const db = memoryDb()
    const sent: string[] = []
    const send = async (t: string) => (sent.push(t), true)
    await alertOn(db, cfg, send, result({ access: 'OPEN', status: 200 }))
    await alertOn(db, cfg, send, result({ access: 'OPEN', status: 200 }))
    await alertOn(db, cfg, send, result({ access: 'SIGN_IN' }))
    expect(sent).toHaveLength(2)
    expect(sent[0]).toContain('answers without sign-in')
    expect(sent[1]).toContain('asks for sign-in again')
  })

  it('does not alert for hosts meant to be public', async () => {
    const db = memoryDb()
    const sent: string[] = []
    await alertOn(db, cfg, async (t) => (sent.push(t), true), result({ access: 'OPEN', expectedOpen: true }))
    expect(sent).toEqual([])
  })

  it('alerts once per certificate that is close to expiry', async () => {
    const db = memoryDb()
    const sent: string[] = []
    const send = async (t: string) => (sent.push(t), true)
    const cert = { validTo: 1000 + 5 * 86400, daysLeft: 5, issuer: "Let's Encrypt", matchesHost: true, trusted: true, error: null }
    await alertOn(db, cfg, send, result({ cert }))
    await alertOn(db, cfg, send, result({ cert }))
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('expires in 5 days')
  })
})
