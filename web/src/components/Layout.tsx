import type { ReactNode } from 'react'
import { NavLink } from 'react-router-dom'
import { useIncidents, useLatest } from '../lib/api.ts'
import { ago } from '../lib/format.ts'
import { ThemeToggle } from './ThemeToggle.tsx'

const NAV: { to: string; label: string; mobile?: boolean; icon: string }[] = [
  { to: '/', label: 'Posture', mobile: true, icon: 'M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6l8-3z' },
  { to: '/incidents', label: 'Incidents', mobile: true, icon: 'M12 8v5M12 16h.01M12 3a9 9 0 100 18 9 9 0 000-18z' },
  { to: '/host', label: 'Host', mobile: true, icon: 'M3 12h4l3 8 4-16 3 8h4' },
  { to: '/traffic', label: 'Edge traffic', icon: '' },
  { to: '/access', label: 'Access & identity', icon: '' },
  { to: '/bans', label: 'Bans', icon: '' },
  { to: '/exposure', label: 'Exposure', icon: '' },
  { to: '/network', label: 'Network (UniFi)', icon: '' },
  { to: '/backups', label: 'Backups', icon: '' },
  { to: '/delivery', label: 'Delivery & reports', icon: '' },
  { to: '/settings', label: 'Settings', icon: '' },
  { to: '/system', label: 'System & releases', icon: '' },
  { to: '/audit', label: 'Audit log', icon: '' },
]

export const SECTIONS = NAV.filter((n) => n.to !== '/')

const MOBILE = [
  ...NAV.filter((n) => n.mobile),
  { to: '/more', label: 'More', mobile: true, icon: 'M4 6h16M4 12h16M4 18h16' },
]

function Shield() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="text-accent">
      <path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6l8-3z" />
      <path d="M9 12l2 2 4-4" />
    </svg>
  )
}

export function FeedPill() {
  const { data } = useLatest()
  if (!data) return null
  const live = data.snapshot && !data.stale
  return (
    <span
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs ${live ? 'border-live/40' : 'border-warn/50 text-warn'}`}
      title={data.keyId ? `Feed key ${data.keyId}` : undefined}
    >
      <span className={`size-2 rounded-full ${live ? 'bg-live' : 'bg-warn'}`} aria-hidden="true" />
      {data.snapshot ? (live ? 'Feed live' : 'Feed silent') : 'No feed yet'}
      {data.snapshot && <> · {ago(data.age)}<span className="hidden sm:inline"> · signature verified</span></>}
    </span>
  )
}

export function Layout({ children }: { children: ReactNode }) {
  const { data: needsReview } = useIncidents('needs-review')
  const { data: latest } = useLatest()
  const count = needsReview?.incidents.length ?? 0
  const release = latest?.snapshot?.release

  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      <nav aria-label="Primary" className="hidden w-60 shrink-0 flex-col gap-1 border-r border-line bg-sunken px-3 py-5 md:flex">
        <div className="flex items-center gap-2.5 px-2 pb-5">
          <Shield />
          <div className="flex flex-col">
            <strong className="text-[15px]">Keepwatch</strong>
            <span className="text-xs text-muted">{latest?.hostId ?? 'host'}</span>
          </div>
        </div>
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            className={({ isActive }) =>
              `flex items-center justify-between rounded-lg px-3 py-2.5 text-sm ${isActive ? 'bg-panel font-semibold text-ink' : 'text-muted hover:text-ink'}`
            }
          >
            {item.label}
            {item.to === '/incidents' && count > 0 && (
              <span className="rounded-full bg-warn-bg px-2 text-xs text-warn">{count} to review</span>
            )}
          </NavLink>
        ))}
        <div className="mt-auto flex items-center justify-between gap-2 px-1 pt-6">
          <span className="px-2 font-mono text-xs text-muted">
            {release ? <>v{release.version ?? '?'} · {(release.commit ?? '').slice(0, 7)}</> : null}
          </span>
          <ThemeToggle withLabel />
        </div>
      </nav>

      <header className="flex items-center justify-between px-4 pt-4 md:hidden">
        <div className="flex items-center gap-2">
          <Shield />
          <strong>Keepwatch</strong>
        </div>
        <div className="flex items-center gap-2">
          <FeedPill />
          <ThemeToggle />
        </div>
      </header>

      <main className="min-w-0 flex-1 px-4 pt-4 pb-28 sm:px-6 md:px-8 md:py-6">
        <div className="mx-auto flex max-w-6xl flex-col gap-5">{children}</div>
      </main>

      <nav
        aria-label="Primary mobile"
        className="fixed inset-x-0 bottom-0 grid grid-cols-4 border-t border-line bg-sunken px-1 pt-1 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:hidden"
      >
        {MOBILE.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            className={({ isActive }) =>
              `flex min-h-12 flex-col items-center justify-center gap-0.5 text-[11px] ${isActive ? 'font-semibold text-ink' : 'text-muted'}`
            }
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d={item.icon} />
            </svg>
            {item.label}
          </NavLink>
        ))}
      </nav>
    </div>
  )
}
