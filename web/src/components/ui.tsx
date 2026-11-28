import type { ReactNode } from 'react'
import type { Status } from '../lib/posture.ts'

const BADGE: Record<Status, string> = {
  OK: 'bg-ok-bg text-ok',
  WARNING: 'bg-warn-bg text-warn',
  CRITICAL: 'bg-crit-bg text-crit',
  PARTIAL: 'bg-unk-bg text-unk',
  UNKNOWN: 'hatch text-unk border border-line',
}

export function Badge({ status }: { status: Status }) {
  return (
    <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold tracking-wide ${BADGE[status]}`}>
      {status}
    </span>
  )
}

export function Card({
  title,
  status,
  children,
  action,
  className = '',
}: {
  title?: ReactNode
  status?: Status
  children: ReactNode
  action?: ReactNode
  className?: string
}) {
  const border =
    status === 'CRITICAL' ? 'border-crit/50' : status === 'WARNING' ? 'border-warn/50' : 'border-line'
  return (
    <section className={`flex min-w-0 flex-col gap-3 rounded-xl border bg-panel p-4 sm:p-5 ${border} ${className}`}>
      {(title || status || action) && (
        <header className="flex items-center justify-between gap-3">
          {title && <h2 className="text-sm font-semibold tracking-wide text-muted uppercase">{title}</h2>}
          <div className="flex items-center gap-2">
            {action}
            {status && <Badge status={status} />}
          </div>
        </header>
      )}
      {children}
    </section>
  )
}

export function Stat({ value, label, tone }: { value: ReactNode; label: string; tone?: 'warn' | 'crit' }) {
  const color = tone === 'crit' ? 'text-crit' : tone === 'warn' ? 'text-warn' : ''
  return (
    <div className="flex min-w-0 flex-col">
      <span className={`font-mono text-xl tabular-nums sm:text-2xl ${color}`}>{value}</span>
      <span className="text-xs text-muted">{label}</span>
    </div>
  )
}

export function Rows({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="flex flex-col divide-y divide-line text-sm">
      {rows.map(([k, v], i) => (
        <div key={i} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
          <dt className="text-muted">{k}</dt>
          <dd className="text-right font-mono tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: string; children?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold">{title}</h1>
        {subtitle && <p className="text-sm text-muted">{subtitle}</p>}
      </div>
      {children}
    </header>
  )
}

export function Note({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border border-line bg-sunken p-3 text-sm text-muted">{children}</p>
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-sm text-muted">{children}</p>
}

export function Unknown({ reason }: { reason: string }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="hatch h-2 rounded" />
      <span className="text-xs text-muted">{reason}</span>
    </div>
  )
}
