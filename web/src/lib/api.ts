import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      'x-guardian-request': '1',
      ...(init.headers ?? {}),
    },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, (body as { error?: string }).error ?? res.statusText)
  return body as T
}

export const post = <T,>(path: string, data: unknown) =>
  api<T>(path, { method: 'POST', body: JSON.stringify(data) })

// Shapes from the snapshot contract. Everything below `views` comes from
// keepwatch and may be missing or UNKNOWN, so readers treat every field as optional.
export type Level = 'warning' | 'critical'
export interface ActiveIncident {
  level?: Level
  peak?: number | null
  first_observed?: number | null
  partial?: boolean
}
export interface IncidentView {
  state?: string
  active?: Record<string, ActiveIncident>
  previous_24h?: History
  error?: string
}
export interface History {
  coverage?: string
  samples?: number
  gaps?: number
  counts?: Record<string, number | null>
  peaks?: Record<string, number | null>
}
export interface Threshold {
  warning?: number
  critical?: number
  recovery?: number
  seconds?: number
}

export type CountryState = 'RESOLVED' | 'PENDING' | 'UNAVAILABLE'
interface BanCommon {
  address: string
  first_seen: number
  country_code: string | null
  country_name: string | null
  country_state: CountryState
}
export interface PermanentBan extends BanCommon {
  set: string
  persisted: boolean | null
}
export interface TemporaryBan extends BanCommon {
  jail: string
  banned_at: number | null
  duration: number | null
  expires_at: number | null
}
interface BanSection<E> {
  state?: 'AVAILABLE' | 'UNAVAILABLE' | 'UNKNOWN'
  total?: number
  invalid?: number
  truncated?: boolean
  countries?: Record<string, number>
  entries?: E[]
}
export interface BansView {
  state_file?: string
  state?: 'CURRENT' | 'STALE' | 'UNKNOWN'
  generated_at?: number | null
  geoip?: { state?: string; database?: string; built_at?: number | null }
  permanent?: BanSection<PermanentBan> & { sets?: { name: string; state?: string; count?: number | null; persisted?: number | null }[] }
  temporary?: BanSection<TemporaryBan> & { jails?: { name: string; bantime?: number | null; count?: number | null }[] }
  error?: string
}

export interface Snapshot {
  schema: string
  host_id: string
  seq: number
  generated_at: number
  release?: { version?: string; commit?: string; metadata?: string }
  live: Partial<Record<'cpu' | 'memory' | 'disk' | 'swap' | 'rx' | 'tx' | 'errors', number>>
  views: {
    status?: { units?: Record<string, Record<string, string>>; [k: string]: unknown }
    health?: { state?: string; totals?: Record<string, number>; targets?: Record<string, string>; observations?: string }
    security?: IncidentView
    traffic?: IncidentView
    auth?: {
      ssh?: History
      authentik?: History
      coverage_reasons?: Record<string, Record<string, { count?: number; last_observed?: string }>>
      error?: string
    }
    unifi?: {
      state?: string
      latest_poll?: string
      inventory_fresh?: boolean
      device_count?: number | null
      online?: number | null
      lan?: string
      devices?: Record<string, Record<string, unknown>>
      error?: string
    }
    backup?: {
      backup_status?: string
      backup_age_hours?: number | null
      backup_active_incidents?: number | null
      restore_verified?: boolean
      logrotate_check?: string
      error?: string
    }
    outbox?: Record<
      string,
      { state?: string; pending?: number | null; delivery?: { status?: string; ambiguous_retries?: number | null; may_duplicate?: boolean } }
    >
    credentials?: { state?: string; expiry?: string; rotation_due?: string | null; days_until_rotation?: number | null }
    doctor?: Record<string, unknown>
    corrections?: Record<string, unknown>
    report?: { preview?: string | null }
    bans?: BansView
    routers?: RoutersView
    version?: { version?: string; commit?: string; metadata?: string }
  }
  config: {
    security: { interface: string | null; network_floor_bytes_per_second: number | null; thresholds: Record<string, Threshold> } | null
    traffic: { max_read_bytes: number | null; thresholds: Record<string, Threshold>; client_attribution_enabled: boolean } | null
    auth: { known_ssh_ips: string[]; token_expiry: string | null } | null
  }
}

export interface Latest {
  now: number
  seq?: number
  receivedAt?: number
  age?: number
  stale?: boolean
  keyId?: string
  hostId?: string
  watch: { silent: boolean; lastAcceptedAt: number | null; silenceSeconds: number }
  snapshot: Snapshot | null
}

export interface Incident {
  id: number
  source: string
  key: string
  level: Level
  opened_at: number
  closed_at: number | null
  peak: number | null
  partial: number
  last_seen: number
  acks?: number
}

export type RouterAuth = 'authentik' | 'pangolin' | 'basic' | 'forward' | 'none' | 'unknown'
export interface RouterEntry {
  name: string
  provider: string | null
  rule: string | null
  hosts: string[]
  entrypoints: string[]
  middlewares: string[]
  auth: RouterAuth
  https_redirect?: boolean
  tls: boolean | null
  service: string | null
  status: string | null
}
export interface RoutersView {
  state?: 'CURRENT' | 'STALE' | 'UNKNOWN'
  source?: string | null
  generated_at?: number | null
  total?: number
  without_auth?: number
  routers?: RouterEntry[]
  error?: string
}

export type Access = 'SIGN_IN' | 'OPEN' | 'REDIRECT' | 'FORBIDDEN' | 'NOT_FOUND' | 'ERROR' | 'UNREACHABLE' | 'NO_DNS' | 'REFUSED'
export interface ProbeResult {
  host: string
  checkedAt: number
  address: string | null
  access: Access
  expectedOpen: boolean
  status: number | null
  location: string | null
  signInVia: string | null
  cert: { validTo: number | null; daysLeft: number | null; issuer: string | null; matchesHost: boolean; trusted: boolean; error: string | null } | null
  tls: string | null
  httpRedirectsToHttps: boolean | null
  error: string | null
}
export interface Exposure {
  enabled: boolean
  intervalSeconds: number
  lastRun: number | null
  running: boolean
  hosts: string[]
  authHosts: string[]
  publicHosts: string[]
  results: ProbeResult[]
}

export function useExposure() {
  return useQuery({
    queryKey: ['exposure'],
    queryFn: () => api<Exposure>('/api/exposure'),
    refetchInterval: (q) => (q.state.data?.running ? 5_000 : 60_000),
  })
}

export function useLatest() {
  return useQuery({ queryKey: ['latest'], queryFn: () => api<Latest>('/api/latest'), refetchInterval: 30_000 })
}

export function useMetrics(names: string[], hours: number) {
  return useQuery({
    queryKey: ['metrics', names.join(','), hours],
    queryFn: () =>
      api<{ since: number; now: number; series: Record<string, { t: number; v: number }[]> }>(
        `/api/metrics?names=${encodeURIComponent(names.join(','))}&hours=${hours}`,
      ),
    refetchInterval: 60_000,
  })
}

export function useIncidents(status: 'needs-review' | 'open' | 'all') {
  return useQuery({
    queryKey: ['incidents', status],
    queryFn: () => api<{ incidents: Incident[] }>(`/api/incidents?status=${status}`),
    refetchInterval: 30_000,
  })
}

/** Refetch everything when the server accepts a new snapshot. */
export function useLiveUpdates(enabled: boolean) {
  const client = useQueryClient()
  useEffect(() => {
    if (!enabled) return
    const source = new EventSource('/api/events')
    source.addEventListener('snapshot', () => {
      void client.invalidateQueries({ queryKey: ['latest'] })
      void client.invalidateQueries({ queryKey: ['incidents'] })
    })
    return () => source.close()
  }, [enabled, client])
}
