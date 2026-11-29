import { useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Badge, Card, Empty, Note, PageHeader, Stat } from '../components/ui.tsx'
import { post, useExposure, useLatest, type Access, type ProbeResult, type RouterEntry } from '../lib/api.ts'
import { ago, date, num } from '../lib/format.ts'
import type { Status } from '../lib/posture.ts'

const CERT_WARN_DAYS = 14

const ACCESS_TEXT: Record<Access, string> = {
  SIGN_IN: 'Sign-in required',
  OPEN: 'Open',
  REDIRECT: 'Redirects',
  FORBIDDEN: 'Forbidden',
  NOT_FOUND: 'Not found',
  ERROR: 'Server error',
  UNREACHABLE: 'Unreachable',
  NO_DNS: 'No DNS',
  REFUSED: 'Not probed',
}

const AUTH_TEXT: Record<RouterEntry['auth'], string> = {
  authentik: 'Authentik',
  pangolin: 'Pangolin Badger',
  basic: 'Basic auth',
  forward: 'Forward auth',
  none: 'None',
  unknown: 'Unknown',
}

/** Severity of one probed host, for sorting and the badge colour. */
export function severity(r: ProbeResult): Status {
  if (r.access === 'OPEN' && !r.expectedOpen) return 'CRITICAL'
  if (r.cert && r.cert.daysLeft != null && r.cert.daysLeft < CERT_WARN_DAYS) return 'WARNING'
  if (r.cert && !r.cert.trusted) return 'WARNING'
  if (r.access === 'NOT_FOUND' || r.access === 'ERROR' || r.access === 'NO_DNS') return 'WARNING'
  if (r.access === 'UNREACHABLE' || r.access === 'REFUSED') return 'UNKNOWN'
  return 'OK'
}

const RANK: Record<Status, number> = { CRITICAL: 0, WARNING: 1, UNKNOWN: 2, PARTIAL: 3, OK: 4 }

function hostOf(location: string | null, host: string): string | null {
  if (!location) return null
  try {
    const u = new URL(location, `https://${host}/`)
    return u.hostname === host ? u.pathname : u.hostname
  } catch {
    return null
  }
}

function AccessCell({ r }: { r: ProbeResult }) {
  const sev = severity(r)
  const tone = r.access === 'OPEN' && !r.expectedOpen ? 'text-crit' : r.access === 'SIGN_IN' ? '' : 'text-muted'
  return (
    <span className="flex flex-col">
      <span className={`font-medium ${tone}`}>
        {ACCESS_TEXT[r.access]}
        {r.status != null && <span className="font-mono text-xs whitespace-nowrap text-muted"> · {r.status}</span>}
      </span>
      <span className="text-xs text-muted">
        {r.access === 'SIGN_IN' && r.signInVia ? `via ${r.signInVia}` : null}
        {r.access === 'REDIRECT' ? `to ${hostOf(r.location, r.host) ?? '?'}` : null}
        {r.access === 'OPEN' && r.expectedOpen ? 'allowed: public or has its own login' : null}
        {r.access === 'OPEN' && !r.expectedOpen ? 'no sign-in in front' : null}
        {r.access === 'NOT_FOUND' ? 'no app behind this name?' : null}
        {(r.access === 'UNREACHABLE' || r.access === 'REFUSED' || r.access === 'NO_DNS') && r.error}
      </span>
      <span className="sr-only">{sev}</span>
    </span>
  )
}

function CertCell({ r }: { r: ProbeResult }) {
  const c = r.cert
  if (!c) return <span className="text-muted">—</span>
  const soon = c.daysLeft != null && c.daysLeft < CERT_WARN_DAYS
  return (
    <span className="flex flex-col">
      <span className={soon ? 'text-warn' : ''}>
        {c.daysLeft == null ? 'unknown' : c.daysLeft < 0 ? 'expired' : `${num(c.daysLeft)} days`}
        {!c.trusted && <span className="text-warn"> · {c.matchesHost ? 'untrusted' : 'wrong name'}</span>}
      </span>
      <span className="text-xs text-muted">
        {c.issuer ?? '—'}
        {c.validTo != null ? ` · ${date(c.validTo)}` : ''}
      </span>
    </span>
  )
}

function RouterCell({ router }: { router: RouterEntry | undefined }) {
  if (!router) return <span className="text-muted">—</span>
  return (
    <span className="flex flex-col">
      <span className={router.auth === 'none' ? 'text-warn' : ''}>{AUTH_TEXT[router.auth]}</span>
      <span className="font-mono text-xs text-muted">{router.name}</span>
    </span>
  )
}

function Bool({ value, yes, no }: { value: boolean | null; yes: string; no: string }) {
  if (value == null) return <span className="text-muted">—</span>
  return value ? <span>{yes}</span> : <span className="text-warn">{no}</span>
}

export function Exposure() {
  const { data, isLoading } = useExposure()
  const latest = useLatest().data
  const client = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const host = latest?.hostId ?? 'the monitored host'
  const routersView = latest?.snapshot?.views.routers
  const routers = routersView?.routers ?? []

  if (isLoading) return null
  if (!data) return <Empty>Exposure checks are not available.</Empty>

  const byHost = new Map<string, RouterEntry>()
  for (const r of routers) {
    if (r.https_redirect) continue
    for (const h of r.hosts) if (!byHost.has(h)) byHost.set(h, r)
  }

  const results = [...data.results].sort((a, b) => RANK[severity(a)] - RANK[severity(b)] || a.host.localeCompare(b.host))
  const open = results.filter((r) => r.access === 'OPEN' && !r.expectedOpen).length
  const expiring = results.filter((r) => r.cert?.daysLeft != null && r.cert.daysLeft < CERT_WARN_DAYS).length
  const notFound = results.filter((r) => r.access === 'NOT_FOUND' || r.access === 'NO_DNS').length
  const signedIn = results.filter((r) => r.access === 'SIGN_IN').length
  const probed = new Set(results.map((r) => r.host))
  const unprobedNoAuth = routers.filter((r) => r.auth === 'none' && !r.https_redirect && !r.hosts.some((h) => probed.has(h)))

  const runNow = async () => {
    setError(null)
    try {
      await post('/api/exposure/run', {})
      await client.invalidateQueries({ queryKey: ['exposure'] })
    } catch (err) {
      setError(err instanceof Error && err.message === 'too_soon' ? 'A check ran less than a minute ago.' : 'Could not start the check.')
    }
  }

  const cells = (r: ProbeResult): ReactNode[] => [
    <span className="font-mono">{r.host}</span>,
    <AccessCell r={r} />,
    <CertCell r={r} />,
    <span className="font-mono text-xs">{r.tls ?? '—'}</span>,
    <Bool value={r.httpRedirectsToHttps} yes="Yes" no="No" />,
    <RouterCell router={byHost.get(r.host)} />,
  ]

  return (
    <>
      <PageHeader
        title="Exposure"
        subtitle={`What an anonymous visitor on the internet sees on ${host}'s hostnames, checked from the portal host.`}
      >
        {data.enabled && (
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted">
              {data.running ? 'Checking…' : `Checked ${ago(data.lastRun != null ? Date.now() / 1000 - data.lastRun : null)}`}
            </span>
            <button
              type="button"
              onClick={runNow}
              disabled={data.running}
              className="min-h-10 rounded-lg border border-line bg-panel px-3 text-sm disabled:opacity-50"
            >
              Check now
            </button>
          </div>
        )}
      </PageHeader>
      {error && <p role="alert" className="text-sm text-crit">{error}</p>}

      {!data.enabled ? (
        <Note>
          Exposure checks are off. Set <code>PROBE_HOSTS</code> (hostnames to check) or <code>PROBE_DOMAINS</code> (check every
          hostname from Keepwatch's router list under these domains) in the portal's environment, plus <code>PROBE_AUTH_HOSTS</code>{' '}
          (your sign-in hostnames) and <code>PROBE_PUBLIC_HOSTS</code> (hostnames allowed to answer without the proxy's sign-in: public sites, or apps with their own login).
        </Note>
      ) : (
        <>
          <Card>
            <div className="flex flex-wrap gap-6">
              <Stat value={num(open)} label="open without sign-in" tone={open ? 'crit' : undefined} />
              <Stat value={num(expiring)} label={`certificates under ${CERT_WARN_DAYS} days`} tone={expiring ? 'warn' : undefined} />
              <Stat value={num(notFound)} label="no app or no DNS" tone={notFound ? 'warn' : undefined} />
              <Stat value={num(signedIn)} label="behind sign-in" />
              <Stat value={num(results.length)} label="hostnames checked" />
            </div>
            <p className="text-xs text-muted">
              One anonymous request per hostname over HTTPS and HTTP every {Math.round(data.intervalSeconds / 60)} min, without
              following redirects. Nothing on {host} is changed.
              {routersView
                ? ' Pangolin puts Badger in front of every resource; only the outside check shows whether SSO is actually on.'
                : ' Router details appear once Keepwatch sends its router list.'}
            </p>
          </Card>

          <Card title="Hostnames">
            {results.length === 0 ? (
              <p className="text-sm text-muted">{data.running ? 'First check running…' : 'No results yet. The first check runs shortly after start-up.'}</p>
            ) : (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full text-left text-sm">
                    <thead className="text-xs text-muted uppercase">
                      <tr className="border-b border-line">
                        {['Hostname', 'From outside', 'Certificate', 'TLS', 'HTTP → HTTPS', 'Router auth'].map((h) => (
                          <th key={h} scope="col" className="py-2 pr-4 font-semibold">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {results.map((r) => (
                        <tr key={r.host} className={severity(r) === 'CRITICAL' ? 'bg-crit-bg/40' : ''}>
                          {cells(r).map((c, i) => (
                            <td key={i} className="py-2.5 pr-4 align-top">
                              {c}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <ul className="flex flex-col divide-y divide-line md:hidden">
                  {results.map((r) => (
                    <li key={r.host} className="flex flex-col gap-2 py-3 text-sm">
                      <span className="flex items-center justify-between gap-2">
                        <span className="font-mono break-all">{r.host}</span>
                        <Badge status={severity(r)} />
                      </span>
                      <AccessCell r={r} />
                      <span className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                        <span>
                          Cert: {r.cert?.daysLeft != null ? `${num(r.cert.daysLeft)} days` : '—'}
                          {r.cert && !r.cert.trusted ? ' (untrusted)' : ''}
                        </span>
                        <span>{r.tls ?? '—'}</span>
                        <span>HTTP→HTTPS: {r.httpRedirectsToHttps == null ? '—' : r.httpRedirectsToHttps ? 'yes' : 'no'}</span>
                        {byHost.get(r.host) && <span>Router auth: {AUTH_TEXT[byHost.get(r.host)!.auth]}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>
        </>
      )}

      {unprobedNoAuth.length > 0 && (
        <Card title="Routers without sign-in, not checked from outside" status="WARNING">
          <p className="text-sm text-muted">
            Keepwatch reports these Traefik routers with no authentication middleware, and their hostnames are not in the probe list.
            Check that each is meant to be public.
          </p>
          <ul className="flex flex-col divide-y divide-line text-sm">
            {unprobedNoAuth.map((r) => (
              <li key={r.name} className="flex flex-wrap justify-between gap-2 py-2">
                <span className="font-mono">{r.hosts.join(', ') || r.rule || r.name}</span>
                <span className="font-mono text-xs text-muted">{r.name}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  )
}
