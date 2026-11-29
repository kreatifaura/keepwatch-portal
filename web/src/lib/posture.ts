import type { History, IncidentView, Latest, Snapshot } from './api.ts'

export type Status = 'OK' | 'WARNING' | 'CRITICAL' | 'PARTIAL' | 'UNKNOWN'

const RANK: Record<Status, number> = { OK: 0, PARTIAL: 1, UNKNOWN: 2, WARNING: 3, CRITICAL: 4 }

export function worst(...statuses: Status[]): Status {
  return statuses.reduce<Status>((a, b) => (RANK[b] > RANK[a] ? b : a), 'OK')
}

export interface Area {
  id: 'host' | 'traffic' | 'access' | 'backups' | 'network' | 'delivery'
  label: string
  status: Status
  reason: string
}

function incidentStatus(view: IncidentView | undefined): { status: Status; reason: string } {
  if (!view || view.error) return { status: 'UNKNOWN', reason: 'View unavailable' }
  if (view.state !== 'AVAILABLE') return { status: 'UNKNOWN', reason: `State ${view.state ?? 'missing'}` }
  const active = Object.entries(view.active ?? {})
  const critical = active.filter(([, a]) => a.level === 'critical')
  if (critical.length) return { status: 'CRITICAL', reason: critical.map(([k]) => k).join(', ') }
  if (active.length) return { status: 'WARNING', reason: active.map(([k]) => k).join(', ') }
  if (view.previous_24h?.coverage === 'PARTIAL') return { status: 'PARTIAL', reason: '24 h coverage partial' }
  return { status: 'OK', reason: 'No active incidents' }
}

function coverage(h: History | undefined): boolean {
  return h?.coverage !== undefined && h.coverage !== 'PARTIAL'
}

export function areas(s: Snapshot): Area[] {
  const v = s.views
  const host = incidentStatus(v.security)
  const traffic = incidentStatus(v.traffic)

  let access: { status: Status; reason: string }
  if (!v.auth || v.auth.error) access = { status: 'UNKNOWN', reason: 'View unavailable' }
  else if (coverage(v.auth.ssh) && coverage(v.auth.authentik)) access = { status: 'OK', reason: 'Full coverage' }
  else access = { status: 'PARTIAL', reason: 'Coverage partial; counts are a floor' }

  let backups: { status: Status; reason: string }
  const b = v.backup
  if (!b || b.error || !b.backup_status || b.backup_status === 'UNKNOWN') backups = { status: 'UNKNOWN', reason: 'No backup assessment' }
  else if (b.backup_status !== 'SUCCESS') backups = { status: 'CRITICAL', reason: `Last backup ${b.backup_status}` }
  else if ((b.backup_active_incidents ?? 0) > 0) backups = { status: 'WARNING', reason: `${b.backup_active_incidents} backup incident(s)` }
  else if (b.logrotate_check === 'FAILED') backups = { status: 'WARNING', reason: 'Log rotation check failed' }
  else backups = { status: 'OK', reason: 'Last backup succeeded' }

  let network: { status: Status; reason: string }
  const u = v.unifi
  if (!u || u.error || u.state !== 'AVAILABLE' || !u.inventory_fresh) network = { status: 'UNKNOWN', reason: 'Inventory not fresh' }
  else if (u.lan === 'DRIFT') network = { status: 'WARNING', reason: 'LAN differs from baseline' }
  else if (u.lan !== 'MATCH') network = { status: 'PARTIAL', reason: 'LAN baseline not checked' }
  else network = { status: 'OK', reason: 'LAN matches baseline' }

  let delivery: { status: Status; reason: string } = { status: 'OK', reason: 'Queues empty' }
  const boxes = Object.entries(v.outbox ?? {})
  if (!boxes.length) delivery = { status: 'UNKNOWN', reason: 'No outbox data' }
  for (const [name, box] of boxes) {
    if (box.delivery?.may_duplicate) delivery = { status: worst(delivery.status, 'WARNING'), reason: `${name}: may duplicate` }
    else if ((box.pending ?? 0) > 0) delivery = { status: worst(delivery.status, 'WARNING'), reason: `${name}: ${box.pending} queued` }
    else if (box.pending == null && delivery.status === 'OK') delivery = { status: 'PARTIAL', reason: `${name}: queue ${box.state ?? 'unknown'}` }
  }

  return [
    { id: 'host', label: 'Host', ...host },
    { id: 'traffic', label: 'Edge traffic', ...traffic },
    { id: 'access', label: 'Access & identity', ...access },
    { id: 'backups', label: 'Backups', ...backups },
    { id: 'network', label: 'Network · UniFi', ...network },
    { id: 'delivery', label: 'Telegram delivery', ...delivery },
  ]
}

export interface Overall {
  status: Status
  headline: string
  detail: string
  items: string[]
}

/** A stale or missing feed overrides everything: nothing below it is current. */
export function overall(latest: Latest | undefined): Overall {
  if (!latest?.snapshot) {
    return { status: 'UNKNOWN', headline: 'No snapshot received yet', detail: 'Waiting for the first signed snapshot from the feed.', items: [] }
  }
  if (latest.stale) {
    return {
      status: 'UNKNOWN',
      headline: 'Feed is silent — data below is not current',
      detail: `Last signed snapshot ${Math.round((latest.age ?? 0) / 60)} min ago. Check ${latest.hostId ?? 'the monitored host'} directly.`,
      items: [],
    }
  }
  const list = areas(latest.snapshot)
  const status = worst(...list.map((a) => a.status))
  const warn = list.filter((a) => a.status === 'WARNING').length
  const crit = list.filter((a) => a.status === 'CRITICAL').length
  const unk = list.filter((a) => a.status === 'UNKNOWN' || a.status === 'PARTIAL')
  const headline =
    status === 'OK'
      ? 'All clear'
      : crit
        ? `Critical — ${crit} area${crit > 1 ? 's' : ''} need attention`
        : warn
          ? `Watch — ${warn} area${warn > 1 ? 's' : ''} warning`
          : 'Incomplete picture'
  const items = [...list]
    .filter((a) => a.status !== 'OK')
    .sort((a, b) => RANK[b.status] - RANK[a.status])
    .map((a) => `${a.label}: ${a.reason}`)
  const detail = items.length || unk.length ? '' : 'Every signal reports normal.'
  return { status, headline, detail, items }
}
