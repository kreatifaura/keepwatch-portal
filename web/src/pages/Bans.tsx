import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Card, Empty, Note, PageHeader, Stat } from '../components/ui.tsx'
import { useLatest, type BansView, type PermanentBan, type TemporaryBan } from '../lib/api.ts'
import { ago, date, dateTime, num } from '../lib/format.ts'
import type { Status } from '../lib/posture.ts'

const BanMap = lazy(() => import('./BanMap.tsx'))

const PAGE = 100
const OLD_DATABASE = 45 * 86400

const regions = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' })
  } catch {
    return null
  }
})()

export function flag(code: string | null): string {
  if (!code || !/^[A-Z]{2}$/.test(code)) return ''
  return String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65))
}

export function countryName(code: string | null, name: string | null): string {
  if (!code) return 'Unknown'
  if (name) return name
  try {
    return regions?.of(code) ?? code
  } catch {
    return code
  }
}

/** Seconds as "1 h 05 min", "12 min 30 s", "permanent". */
export function span(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '—'
  if (seconds < 0) return 'permanent'
  const s = Math.round(seconds)
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (d) return `${d} d ${h} h`
  if (h) return `${h} h ${String(m).padStart(2, '0')} min`
  if (m) return `${m} min ${String(s % 60).padStart(2, '0')} s`
  return `${s % 60} s`
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now() / 1000)
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() / 1000), 1000)
    return () => clearInterval(id)
  }, [])
  return now
}

function Country({ code, name, state }: { code: string | null; name: string | null; state: string }) {
  if (!code) {
    return <span className="text-muted">{state === 'PENDING' ? 'Looking up…' : 'Unknown'}</span>
  }
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden="true">{flag(code)}</span>
      <span>{countryName(code, name)}</span>
      <span className="font-mono text-xs text-muted">{code}</span>
    </span>
  )
}

function matches(entry: PermanentBan | TemporaryBan, query: string, country: string): boolean {
  if (country && (entry.country_code ?? '??') !== country) return false
  if (!query) return true
  const q = query.toLowerCase()
  return (
    entry.address.toLowerCase().includes(q) ||
    countryName(entry.country_code, entry.country_name).toLowerCase().includes(q) ||
    (entry.country_code ?? '').toLowerCase() === q
  )
}

function sectionStatus(state: string | undefined, stale: boolean): Status {
  if (state === 'UNAVAILABLE') return 'CRITICAL'
  if (state !== 'AVAILABLE' || stale) return 'UNKNOWN'
  return 'OK'
}

function TopCountries({
  counts,
  selected,
  onSelect,
}: {
  counts: Record<string, number>
  selected: string
  onSelect: (code: string) => void
}) {
  const top = Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
  if (!top.length) return null
  return (
    <ul className="flex flex-wrap gap-2" aria-label="Most banned countries">
      {top.map(([code, n]) => {
        const real = code === '??' ? null : code
        const active = selected === code
        return (
          <li key={code}>
            <button
              type="button"
              aria-pressed={active}
              onClick={() => onSelect(active ? '' : code)}
              className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-sm ${active ? 'border-accent bg-ok-bg' : 'border-line bg-sunken'}`}
            >
              <span aria-hidden="true">{flag(real)}</span>
              {real ? countryName(real, null) : 'Unknown'}
              <span className="font-mono text-xs text-muted">{num(n)}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function List<E extends PermanentBan | TemporaryBan>({
  entries,
  query,
  country,
  head,
  row,
  card,
  empty,
}: {
  entries: E[]
  query: string
  country: string
  head: string[]
  row: (e: E) => ReactNode[]
  card: (e: E) => ReactNode
  empty: string
}) {
  const [limit, setLimit] = useState(PAGE)
  const shown = useMemo(() => entries.filter((e) => matches(e, query, country)), [entries, query, country])
  useEffect(() => setLimit(PAGE), [query, country])

  if (!entries.length) return <p className="text-sm text-muted">{empty}</p>
  if (!shown.length) return <p className="text-sm text-muted">No entries match the filter.</p>

  const page = shown.slice(0, limit)
  return (
    <>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-muted uppercase">
            <tr className="border-b border-line">
              {head.map((h) => (
                <th key={h} scope="col" className="py-2 pr-4 font-semibold">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {page.map((e) => (
              <tr key={e.address}>
                {row(e).map((cell, i) => (
                  <td key={i} className={`py-2 pr-4 ${i === 0 ? 'font-mono whitespace-nowrap' : i === 1 ? '' : 'whitespace-nowrap'}`}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="flex flex-col divide-y divide-line md:hidden">
        {page.map((e) => (
          <li key={e.address} className="flex flex-col gap-1 py-3 text-sm">
            {card(e)}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <span>
          Showing {num(page.length)} of {num(shown.length)}
          {shown.length !== entries.length ? ` (filtered from ${num(entries.length)})` : ''}
        </span>
        {shown.length > limit && (
          <button type="button" onClick={() => setLimit(limit + PAGE)} className="min-h-10 rounded-lg border border-line px-3 text-sm text-ink">
            Show {num(Math.min(PAGE, shown.length - limit))} more
          </button>
        )}
      </div>
    </>
  )
}

function Persisted({ value }: { value: boolean | null }) {
  if (value === null) return <span className="text-muted">—</span>
  return value ? <span>Yes</span> : <span className="text-warn" title="Not in firewalld's permanent ipset; lost on reload">Runtime only</span>
}

function Remaining({ ban, now }: { ban: TemporaryBan; now: number }) {
  if (ban.duration != null && ban.duration < 0) return <span>permanent</span>
  if (ban.expires_at == null) return <span className="text-muted">—</span>
  const left = ban.expires_at - now
  if (left <= 0) return <span className="text-muted">expired</span>
  return <span className={`font-mono tabular-nums ${left < 300 ? 'text-muted' : ''}`}>{span(left)}</span>
}

export function Bans() {
  const latest = useLatest().data
  const now = useNow()
  const [query, setQuery] = useState('')
  const [country, setCountry] = useState('')
  const [mapOpen, setMapOpen] = useState<boolean | null>(null)

  const snapshot = latest?.snapshot
  const host = latest?.hostId ?? snapshot?.host_id ?? 'the monitored host'
  const view: BansView | undefined = snapshot?.views.bans
  const permanentCountries = view?.permanent?.countries
  const temporaryCountries = view?.temporary?.countries
  const counts = useMemo(() => {
    const combined = { ...permanentCountries }
    for (const [code, count] of Object.entries(temporaryCountries ?? {})) {
      combined[code] = (combined[code] ?? 0) + count
    }
    return combined
  }, [permanentCountries, temporaryCountries])

  if (!snapshot) return <Empty>No snapshot received yet.</Empty>
  if (!view || view.error || view.state === 'UNKNOWN' || !view.permanent || !view.temporary) {
    return (
      <>
        <PageHeader title="Bans" subtitle={`Addresses ${host} blocks. Read-only.`} />
        <Note>
          Ban lists are not in the snapshot yet. They appear once the Keepwatch release with <code>keepwatch-ban-collector</code> is
          installed on {host} and its timer is enabled (Keepwatch runbook 10, “Ban lists”).
        </Note>
      </>
    )
  }

  const permanent = view.permanent
  const temporary = view.temporary
  const stale = view.state === 'STALE'
  const built = view.geoip?.built_at
  const oldDatabase = built != null && now - built > OLD_DATABASE
  const jails = temporary.jails ?? []
  const sets = permanent.sets ?? []
  const oneSet = sets.length <= 1

  return (
    <>
      <PageHeader title="Bans" subtitle={`Addresses ${host} blocks. Read-only: change bans on the host.`}>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs text-muted">Collected {ago(view.generated_at != null ? now - view.generated_at : null)}</span>
          <button type="button" onClick={() => setMapOpen(true)}
            className="min-h-10 rounded-lg border border-accent px-3 text-sm font-semibold text-accent">
            View ban map
          </button>
        </div>
      </PageHeader>
      {mapOpen !== null && (
        <Suspense fallback={<p role="status" className="text-sm text-muted">Loading ban map…</p>}>
          <BanMap counts={counts} host={host} open={mapOpen} onClose={() => setMapOpen(false)} />
        </Suspense>
      )}

      {stale && <Note>The ban collector has not reported for over five minutes, so these lists may be out of date.</Note>}
      {view.geoip?.state !== 'AVAILABLE' ? (
        <Note>Country lookup is unavailable: the GeoLite2-Country database could not be read on {host}.</Note>
      ) : (
        oldDatabase && (
          <Note>
            Countries come from a GeoLite2-Country database built {date(built)}. Address ownership changes over time, so some
            countries may be wrong until the database is updated.
          </Note>
        )
      )}

      <Card>
        <div className="flex flex-wrap gap-6">
          <Stat value={num(permanent.total)} label="permanent" />
          <Stat value={num(temporary.total)} label="temporary (Fail2Ban)" tone={temporary.total ? 'warn' : undefined} />
          <Stat value={num(Object.keys(counts).filter((c) => c !== '??').length)} label="countries" />
        </div>
        <TopCountries counts={counts} selected={country} onSelect={setCountry} />
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="text-muted">Filter by address or country</span>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="e.g. 2.57.121 or Netherlands"
            className="min-h-11 rounded-lg border border-line bg-sunken px-3"
          />
        </label>
      </Card>

      <Card
        title="Permanent"
        status={sectionStatus(permanent.state, stale)}
        action={<span className="text-xs text-muted">{sets.map((s) => `${s.name}${s.state === 'MISSING' ? ' (missing)' : ''}`).join(', ')}</span>}
      >
        {permanent.state === 'UNAVAILABLE' ? (
          <p className="text-sm text-crit">The permanent block set could not be read on {host}.</p>
        ) : (
          <List
            entries={permanent.entries ?? []}
            query={query}
            country={country}
            head={['Address', 'Country', ...(oneSet ? [] : ['Set']), 'Saved', 'First seen']}
            row={(e) => [
              e.address,
              <Country code={e.country_code} name={e.country_name} state={e.country_state} />,
              ...(oneSet ? [] : [e.set]),
              <Persisted value={e.persisted} />,
              dateTime(e.first_seen),
            ]}
            card={(e) => (
              <>
                <span className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-mono">{e.address}</span>
                  <Country code={e.country_code} name={e.country_name} state={e.country_state} />
                </span>
                <span className="text-xs text-muted">
                  {oneSet ? '' : `${e.set} · `}first seen {dateTime(e.first_seen)}
                  {e.persisted === false ? ' · runtime only' : ''}
                </span>
              </>
            )}
            empty="No permanently blocked addresses."
          />
        )}
        {permanent.truncated && <p className="text-xs text-muted">Only the newest {num(permanent.entries?.length)} are sent; country counts include all {num(permanent.total)}.</p>}
        <p className="text-xs text-muted">“First seen” is when Keepwatch first saw the entry in the set, not when it was added.</p>
      </Card>

      <Card
        title="Temporary · Fail2Ban"
        status={sectionStatus(temporary.state, stale)}
        action={
          <span className="text-xs text-muted">
            {jails.map((j) => `${j.name}${j.bantime != null ? ` · ${span(j.bantime)}` : ''}`).join(', ')}
          </span>
        }
      >
        {temporary.state === 'UNAVAILABLE' ? (
          <p className="text-sm text-crit">Fail2Ban could not be read on {host}.</p>
        ) : (
          <List
            entries={temporary.entries ?? []}
            query={query}
            country={country}
            head={['Address', 'Country', 'Jail', 'Banned at', 'Duration', 'Time left']}
            row={(e) => [
              e.address,
              <Country code={e.country_code} name={e.country_name} state={e.country_state} />,
              e.jail,
              dateTime(e.banned_at),
              span(e.duration),
              <Remaining ban={e} now={now} />,
            ]}
            card={(e) => (
              <>
                <span className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-mono">{e.address}</span>
                  <Country code={e.country_code} name={e.country_name} state={e.country_state} />
                </span>
                <span className="flex flex-wrap justify-between gap-2 text-xs text-muted">
                  <span>
                    {e.jail} · {dateTime(e.banned_at)} · {span(e.duration)}
                  </span>
                  <span>
                    left <Remaining ban={e} now={now} />
                  </span>
                </span>
              </>
            )}
            empty="No addresses are banned by Fail2Ban right now."
          />
        )}
        {temporary.truncated && <p className="text-xs text-muted">Only the newest {num(temporary.entries?.length)} are sent.</p>}
      </Card>
    </>
  )
}
