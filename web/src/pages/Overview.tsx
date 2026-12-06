import { Link } from 'react-router-dom'
import { Chart } from '../components/Chart.tsx'
import { FeedPill } from '../components/Layout.tsx'
import { Badge, Card, PageHeader, Stat, Unknown } from '../components/ui.tsx'
import { useIncidents, useLatest, useMetrics } from '../lib/api.ts'
import { ago, dateTime, label, num, withUnit } from '../lib/format.ts'
import { areas, overall } from '../lib/posture.ts'

const ROUTE = { host: '/host', traffic: '/traffic', access: '/access', backups: '/backups', network: '/network', delivery: '/delivery' }

export function Overview() {
  const { data: latest, isLoading } = useLatest()
  const { data: open } = useIncidents('open')
  const { data: metrics } = useMetrics(['cpu'], 24)

  if (isLoading) return <p className="text-muted">Loading…</p>
  const posture = overall(latest)
  const s = latest?.snapshot
  const list = s ? areas(s) : []
  const byId = Object.fromEntries(list.map((a) => [a.id, a]))

  return (
    <>
      <PageHeader title="Posture" subtitle="Read-only view of persisted Keepwatch observations.">
        <div className="hidden md:block">
          <FeedPill />
        </div>
      </PageHeader>

      <section
        aria-label="Overall status"
        className={`flex flex-col gap-3 rounded-2xl border p-5 sm:flex-row sm:items-center sm:gap-4 ${
          posture.status === 'CRITICAL' ? 'border-crit/50 bg-crit-bg' : posture.status === 'WARNING' ? 'border-warn/50 bg-warn-bg' : 'border-line bg-panel'
        }`}
      >
        <div className="self-start sm:self-center">
          <Badge status={posture.status} />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <strong className="text-lg">{posture.headline}</strong>
          {posture.items.length > 0 && (
            <ul className="flex flex-col gap-1 text-sm text-muted">
              {posture.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
          {posture.detail && !posture.items.length && (
            <span id="stale-note" className="text-sm text-muted">
              {posture.detail}
            </span>
          )}
        </div>
        {(open?.incidents.length ?? 0) > 0 && (
          <Link to="/incidents?status=open" className="min-h-11 content-center self-start rounded-lg bg-accent px-4 text-sm font-semibold text-accent-ink sm:self-center">
            View open incidents
          </Link>
        )}
      </section>

      {s && (
        <div className={`grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 ${latest?.stale ? 'opacity-60' : ''}`} aria-describedby={latest?.stale ? 'stale-note' : undefined}>
          <Card title={<Link to={ROUTE.host}>Host</Link>} status={byId.host?.status}>
            <div className="flex gap-5">
              <Stat value={withUnit('cpu', s.live.cpu)} label="CPU" />
              <Stat value={withUnit('memory', s.live.memory)} label="Memory" />
              <Stat value={withUnit('disk', s.live.disk)} label="Disk" />
            </div>
            <Chart from={metrics?.since} to={metrics?.now} points={metrics?.series.cpu ?? []} threshold={s.config.security?.thresholds.cpu} unit="%" height={64} label="CPU" compact />
            <span className="text-xs text-muted">CPU 24 h · dashed lines = warning and critical</span>
          </Card>

          <Card title={<Link to={ROUTE.traffic}>Edge traffic</Link>} status={byId.traffic?.status}>
            <div className="flex gap-5">
              {(['requests', '4xx', '5xx'] as const).map((k) => (
                <Stat key={k} value={num(s.views.traffic?.previous_24h?.counts?.[k])} label={`${k} · 24 h`} />
              ))}
            </div>
            <span className="text-xs text-muted">{byId.traffic?.reason} · attribution {s.config.traffic?.client_attribution_enabled ? 'on' : 'ClientHost only'}</span>
          </Card>

          <Card title={<Link to={ROUTE.access}>Access &amp; identity</Link>} status={byId.access?.status}>
            <div className="flex gap-5">
              <Stat value={num(s.views.auth?.ssh?.counts?.failure)} label="SSH failures 24 h" />
              <Stat value={num(s.views.auth?.authentik?.counts?.login_failed)} label="Authentik fails" />
              <Stat value={num(s.views.auth?.ssh?.counts?.known)} label="Known-IP logins" />
            </div>
            {byId.access?.status !== 'OK' && <Unknown reason={byId.access?.reason ?? ''} />}
          </Card>

          <Card title={<Link to={ROUTE.backups}>Backups</Link>} status={byId.backups?.status}>
            <span>
              {s.views.backup?.backup_age_hours != null ? `Last backup ${num(s.views.backup.backup_age_hours, 1)} h ago` : 'Backup age unknown'}
            </span>
            <span className="text-sm text-muted">
              Restore {s.views.backup?.restore_verified ? 'verified' : 'not verified by Keepwatch'} · log rotation {s.views.backup?.logrotate_check?.toLowerCase() ?? 'unknown'}
            </span>
          </Card>

          <Card title={<Link to={ROUTE.network}>Network · UniFi</Link>} status={byId.network?.status}>
            <span>
              {s.views.unifi?.device_count != null ? `${s.views.unifi.device_count} devices · ${num(s.views.unifi.online)} online` : 'Inventory unknown'}
            </span>
            <span className="text-sm text-muted">{byId.network?.reason}</span>
          </Card>

          <Card title={<Link to={ROUTE.delivery}>Telegram delivery</Link>} status={byId.delivery?.status}>
            <div className="flex gap-5">
              <Stat
                value={num(Object.values(s.views.outbox ?? {}).reduce((n, b) => n + (b.pending ?? 0), 0))}
                label="queued"
              />
              <Stat
                value={Object.values(s.views.outbox ?? {}).filter((b) => b.delivery?.may_duplicate).length}
                label="may_duplicate"
              />
            </div>
            <span className="text-xs text-muted">{byId.delivery?.reason}</span>
          </Card>
        </div>
      )}

      <Card title="Open incidents" action={<Link to="/incidents?status=all" className="text-sm text-accent">All incidents</Link>}>
        {open?.incidents.length ? (
          <ul className="flex flex-col divide-y divide-line">
            {open.incidents.map((i) => (
              <li key={i.id}>
                <Link to={`/incidents/${i.id}`} className="flex min-h-12 flex-wrap items-center justify-between gap-2 py-2">
                  <span className="flex items-center gap-3">
                    <Badge status={i.level === 'critical' ? 'CRITICAL' : 'WARNING'} />
                    <span>
                      {i.source === 'security' ? 'Host' : 'Traffic'} · {label(i.key)}
                    </span>
                  </span>
                  {i.acks ? <span className="text-xs text-muted">Acknowledged</span> : null}
                  <span className="font-mono text-sm text-muted">
                    since {dateTime(i.opened_at)} · peak {withUnit(i.key, i.peak)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No open incidents in the latest snapshot.</p>
        )}
      </Card>

      {s && (
        <Card title="Attention soon">
          <ul className="flex flex-col gap-2 text-sm">
            <li className="flex flex-wrap justify-between gap-2">
              <span>Authentik API token expiry</span>
              <span className="font-mono text-muted">
                {s.views.credentials?.expiry ?? 'unknown'}
                {s.views.credentials?.days_until_rotation != null && ` · rotate in ${s.views.credentials.days_until_rotation} d`}
              </span>
            </li>
            <li className="flex flex-wrap justify-between gap-2">
              <span>Forwarded client attribution</span>
              <span className="text-muted">{s.config.traffic?.client_attribution_enabled ? 'enabled' : 'disabled by design'}</span>
            </li>
            <li className="flex flex-wrap justify-between gap-2">
              <span>Last snapshot</span>
              <span className="font-mono text-muted">
                #{latest?.seq} · {ago(latest?.age)}
              </span>
            </li>
          </ul>
        </Card>
      )}
    </>
  )
}
