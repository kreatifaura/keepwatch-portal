import { useState, type ReactNode } from 'react'
import { Chart } from '../components/Chart.tsx'
import { Badge, Card, Empty, Note, PageHeader, Rows, Stat } from '../components/ui.tsx'
import { useLatest, useMetrics, type History, type IncidentView, type Snapshot } from '../lib/api.ts'
import { bytesPerSecond, label, num, withUnit } from '../lib/format.ts'
import { areas } from '../lib/posture.ts'

function useSnapshot(): Snapshot | null | undefined {
  return useLatest().data?.snapshot
}

function Missing() {
  return <Empty>No snapshot received yet.</Empty>
}

function Range({ hours, setHours }: { hours: number; setHours: (h: number) => void }) {
  return (
    <div role="group" aria-label="Time range" className="flex gap-2">
      {[1, 24, 168, 720].map((h) => (
        <button
          key={h}
          type="button"
          aria-pressed={hours === h}
          onClick={() => setHours(h)}
          className={`min-h-10 rounded-lg border px-3 text-sm ${hours === h ? 'border-accent bg-ok-bg' : 'border-line bg-panel text-muted'}`}
        >
          {h < 24 ? `${h} h` : h === 24 ? '24 h' : `${h / 24} d`}
        </button>
      ))}
    </div>
  )
}

function ActiveList({ view }: { view: IncidentView | undefined }) {
  const active = Object.entries(view?.active ?? {})
  if (!active.length) return <p className="text-sm text-muted">No active alerts.</p>
  return (
    <ul className="flex flex-col gap-2 text-sm">
      {active.map(([k, a]) => (
        <li key={k} className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <Badge status={a.level === 'critical' ? 'CRITICAL' : 'WARNING'} />
            {label(k)}
          </span>
          <span className="font-mono text-muted">
            peak {withUnit(k, a.peak)}
            {a.partial ? ' · partial' : ''}
          </span>
        </li>
      ))}
    </ul>
  )
}

function HistoryCard({ title, history, keys }: { title: string; history: History | undefined; keys: [string, string][] }) {
  return (
    <Card title={title} status={history?.coverage === 'PARTIAL' ? 'PARTIAL' : history ? 'OK' : 'UNKNOWN'}>
      <div className="flex flex-wrap gap-5">
        {keys.map(([k, l]) => (
          <Stat key={k} value={num(history?.counts?.[k])} label={l} />
        ))}
      </div>
      <span className="text-xs text-muted">
        {num(history?.samples)} samples · {num(history?.gaps)} gaps
        {history?.coverage === 'PARTIAL' && ' · counts are a floor, not a total'}
      </span>
    </Card>
  )
}

export function Host() {
  const s = useSnapshot()
  const [hours, setHours] = useState(24)
  const { data } = useMetrics(['cpu', 'memory', 'disk', 'swap', 'rx', 'tx'], hours)
  if (!s) return <Missing />
  const t = s.config.security?.thresholds ?? {}

  return (
    <>
      <PageHeader title="Host" subtitle={`Interface ${s.config.security?.interface ?? 'unknown'} · values from each snapshot`}>
        <Range hours={hours} setHours={setHours} />
      </PageHeader>
      <Card title="Now" status={areas(s).find((a) => a.id === 'host')?.status}>
        <div className="flex flex-wrap gap-6">
          <Stat value={withUnit('cpu', s.live.cpu)} label="CPU" />
          <Stat value={withUnit('memory', s.live.memory)} label="Memory" />
          <Stat value={withUnit('disk', s.live.disk)} label="Disk" />
          <Stat value={withUnit('swap', s.live.swap)} label="Swap" />
          <Stat value={bytesPerSecond(s.live.rx)} label="Inbound" />
          <Stat value={bytesPerSecond(s.live.tx)} label="Outbound" />
        </div>
        <ActiveList view={s.views.security} />
      </Card>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {(['cpu', 'memory', 'disk', 'swap'] as const).map((m) => (
          <Card key={m} title={label(m)}>
            <Chart from={data?.since} to={data?.now} points={data?.series[m] ?? []} threshold={t[m]} unit="%" label={label(m)} />
            <span className="text-xs text-muted">
              Dashed lines: warning {withUnit(m, t[m]?.warning)}, critical {withUnit(m, t[m]?.critical)}
            </span>
          </Card>
        ))}
        {(['rx', 'tx'] as const).map((m) => (
          <Card key={m} title={label(m)}>
            <Chart from={data?.since} to={data?.now} points={data?.series[m] ?? []} unit=" B/s" label={label(m)} />
          </Card>
        ))}
      </div>
    </>
  )
}

export function Traffic() {
  const s = useSnapshot()
  if (!s) return <Missing />
  const h = s.views.traffic?.previous_24h
  return (
    <>
      <PageHeader title="Edge traffic" subtitle="Traefik access log, as assessed by Keepwatch." />
      <Card title="Active alerts" status={areas(s).find((a) => a.id === 'traffic')?.status}>
        <ActiveList view={s.views.traffic} />
      </Card>
      <HistoryCard
        title="Previous 24 hours"
        history={h}
        keys={[
          ['requests', 'requests'],
          ['4xx', '4xx'],
          ['5xx', '5xx'],
          ['429', '429'],
        ]}
      />
      <Card title="Thresholds">
        <ThresholdTable thresholds={s.config.traffic?.thresholds} />
      </Card>
      <Note>
        Client attribution is {s.config.traffic?.client_attribution_enabled ? 'enabled' : 'disabled; per-client figures use the proxy peer (ClientHost)'}.
        Live request rates are not yet persisted by the traffic monitor, so this page shows incidents and 24-hour totals.
      </Note>
    </>
  )
}

export function Access() {
  const s = useSnapshot()
  if (!s) return <Missing />
  const a = s.views.auth
  const reasons = Object.entries(a?.coverage_reasons ?? {}).flatMap(([src, m]) =>
    Object.entries(m ?? {}).map(([k, v]) => [src, k, v] as const),
  )
  return (
    <>
      <PageHeader title="Access & identity" subtitle="SSH and Authentik observations." />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <HistoryCard
          title="SSH · 24 h"
          history={a?.ssh}
          keys={[
            ['failure', 'failures'],
            ['preauth', 'pre-auth'],
            ['unknown', 'unknown IP'],
            ['known', 'known IP'],
            ['root', 'root'],
          ]}
        />
        <HistoryCard
          title="Authentik · 24 h"
          history={a?.authentik}
          keys={[
            ['login', 'logins'],
            ['login_failed', 'failed'],
            ['sensitive', 'sensitive'],
          ]}
        />
      </div>
      <Card title="Coverage gaps">
        {reasons.length ? (
          <Rows rows={reasons.map(([src, k, v]) => [`${src} · ${k.replace(/_/g, ' ')}`, `${num(v?.count)} · ${v?.last_observed ?? ''}`])} />
        ) : (
          <p className="text-sm text-muted">No current coverage-gap reasons.</p>
        )}
      </Card>
      <Card title="Known SSH addresses">
        {s.config.auth?.known_ssh_ips.length ? (
          <ul className="flex flex-wrap gap-2 font-mono text-sm">
            {s.config.auth.known_ssh_ips.map((ip) => (
              <li key={ip} className="rounded-md border border-line bg-sunken px-2 py-1">
                {ip}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">None configured or not readable.</p>
        )}
      </Card>
    </>
  )
}

export function Network() {
  const s = useSnapshot()
  if (!s) return <Missing />
  const u = s.views.unifi
  const devices = Object.entries(u?.devices ?? {})
  return (
    <>
      <PageHeader title="Network · UniFi" subtitle="Device inventory and LAN baseline." />
      <Card title="Inventory" status={areas(s).find((a) => a.id === 'network')?.status}>
        <Rows
          rows={[
            ['Latest poll', u?.latest_poll ?? 'unknown'],
            ['Inventory fresh', u?.inventory_fresh ? 'yes' : 'no'],
            ['Devices', num(u?.device_count)],
            ['Online', num(u?.online)],
            ['LAN vs baseline', u?.lan ?? 'unknown'],
          ]}
        />
      </Card>
      {devices.length > 0 && (
        <Card title="Devices">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-sm">
              <tbody>
                {devices.map(([name, d]) => (
                  <tr key={name} className="border-t border-line">
                    <td className="py-2">{name}</td>
                    {Object.entries(d).map(([k, v]) => (
                      <td key={k} className="py-2 font-mono text-muted">
                        {k}: {String(v)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      <Note>The UniFi path is immutable under the RC8 recovery policy; the portal only displays it.</Note>
    </>
  )
}

export function Backups() {
  const s = useSnapshot()
  if (!s) return <Missing />
  const b = s.views.backup
  return (
    <>
      <PageHeader title="Backups" subtitle="Backup job and log rotation assessments." />
      <Card title="Latest assessment" status={areas(s).find((a) => a.id === 'backups')?.status}>
        <Rows
          rows={[
            ['Job status', b?.backup_status ?? 'unknown'],
            ['Age', b?.backup_age_hours != null ? `${num(b.backup_age_hours, 1)} h` : 'unknown'],
            ['Active backup incidents', num(b?.backup_active_incidents)],
            ['Log rotation check', b?.logrotate_check ?? 'unknown'],
            ['Restore verified by Keepwatch', b?.restore_verified ? 'yes' : 'no'],
          ]}
        />
      </Card>
      <Note>
        Keepwatch verifies payload checksums against the manifest. That proves the files are intact, not that they restore;
        restore rehearsals are separate operator runs.
      </Note>
    </>
  )
}

export function Delivery() {
  const s = useSnapshot()
  if (!s) return <Missing />
  const boxes = Object.entries(s.views.outbox ?? {})
  return (
    <>
      <PageHeader title="Delivery & reports" subtitle="Telegram outbox state, without message contents." />
      <Card title="Outboxes" status={areas(s).find((a) => a.id === 'delivery')?.status}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="text-left text-xs text-muted">
              <tr>
                <th className="py-2 font-semibold">Component</th>
                <th className="py-2 font-semibold">State</th>
                <th className="py-2 font-semibold">Queued</th>
                <th className="py-2 font-semibold">Delivery</th>
                <th className="py-2 font-semibold">Ambiguous retries</th>
              </tr>
            </thead>
            <tbody>
              {boxes.map(([name, box]) => (
                <tr key={name} className="border-t border-line">
                  <td className="py-2">{name}</td>
                  <td className="py-2 font-mono text-muted">{box.state ?? 'unknown'}</td>
                  <td className="py-2 font-mono">{num(box.pending)}</td>
                  <td className="py-2 font-mono">
                    {box.delivery?.status ?? 'unknown'}
                    {box.delivery?.may_duplicate && <span className="ml-2 text-warn">may duplicate</span>}
                  </td>
                  <td className="py-2 font-mono">{num(box.delivery?.ambiguous_retries)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Card title="Daily report preview">
        {s.views.report?.preview ? (
          <pre className="max-h-[480px] overflow-auto rounded-lg border border-line bg-sunken p-3 font-mono text-xs whitespace-pre-wrap">
            {s.views.report.preview}
          </pre>
        ) : (
          <p className="text-sm text-muted">No preview in the latest snapshot.</p>
        )}
        <span className="text-xs text-muted">A preview of the next report, not a copy of a message already sent.</span>
      </Card>
    </>
  )
}

export function ThresholdTable({ thresholds }: { thresholds: Record<string, { warning?: number; critical?: number; recovery?: number; seconds?: number }> | undefined }): ReactNode {
  const rows = Object.entries(thresholds ?? {})
  if (!rows.length) return <p className="text-sm text-muted">Not available in the latest snapshot.</p>
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[520px] text-sm">
        <thead className="text-left text-xs text-muted">
          <tr>
            <th className="py-2 font-semibold">Metric</th>
            <th className="py-2 font-semibold">Warning</th>
            <th className="py-2 font-semibold">Critical</th>
            <th className="py-2 font-semibold">Recovery</th>
            <th className="py-2 font-semibold">Sustain</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([k, t]) => (
            <tr key={k} className="border-t border-line font-mono">
              <td className="py-2 font-sans">{label(k)}</td>
              <td className="py-2">{withUnit(k, t.warning)}</td>
              <td className="py-2">{withUnit(k, t.critical)}</td>
              <td className="py-2">{withUnit(k, t.recovery)}</td>
              <td className="py-2">{t.seconds != null ? `${t.seconds} s` : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
