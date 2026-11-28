// Set from the server's DISPLAY_TIMEZONE / DISPLAY_LOCALE once auth state loads.
let zone = 'UTC'
let locale = 'en-GB'

export function setDisplay(timeZone: string | undefined, displayLocale: string | undefined) {
  if (timeZone) zone = timeZone
  if (displayLocale) locale = displayLocale
}

/** Hour and minute only, for chart axes. */
export function clock(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString(locale, { timeZone: zone, hour: '2-digit', minute: '2-digit', hour12: false })
}

export function time(epoch: number | null | undefined): string {
  if (epoch == null || !Number.isFinite(epoch)) return 'unknown'
  return new Date(epoch * 1000).toLocaleTimeString(locale, { timeZone: zone, hour: '2-digit', minute: '2-digit', hour12: false, timeZoneName: 'short' })
}

export function dateTime(epoch: number | null | undefined): string {
  if (epoch == null || !Number.isFinite(epoch)) return 'unknown'
  return new Date(epoch * 1000).toLocaleString(locale, {
    timeZone: zone,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZoneName: 'short',
  })
}

export function date(epoch: number | null | undefined): string {
  if (epoch == null || !Number.isFinite(epoch)) return 'unknown'
  return new Date(epoch * 1000).toLocaleDateString(locale, { timeZone: zone, day: 'numeric', month: 'short', year: 'numeric' })
}

export function ago(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return 'unknown'
  const s = Math.max(0, Math.round(seconds))
  if (s < 90) return `${s} s ago`
  if (s < 5400) return `${Math.round(s / 60)} min ago`
  if (s < 172800) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} d ago`
}

export function num(value: number | null | undefined, digits = 0): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return value.toLocaleString(locale, { maximumFractionDigits: digits, minimumFractionDigits: 0 })
}

export function bytesPerSecond(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  const units = ['B/s', 'KiB/s', 'MiB/s', 'GiB/s']
  let v = value
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i += 1
  }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${units[i]}`
}

const UNITS: Record<string, string> = {
  cpu: '%', memory: '%', disk: '%', swap: '%', rx: 'B/s', tx: 'B/s', errors: '/s',
  rx_ratio: '×', tx_ratio: '×', rps: 'req/s', client_per_min: 'req/min',
  '4xx': '/min', '5xx': '/min', '429': '/min', log_mb: 'MiB',
}

export const LABELS: Record<string, string> = {
  cpu: 'CPU', memory: 'Memory', disk: 'Disk', swap: 'Swap', rx: 'Inbound', tx: 'Outbound',
  errors: 'Network errors', rx_ratio: 'Inbound vs baseline', tx_ratio: 'Outbound vs baseline',
  rps: 'Request rate', client_per_min: 'Busiest client', '4xx': '4xx errors', '5xx': '5xx errors',
  '429': '429 rate limits', log_mb: 'Access log size', coverage: 'Log coverage', unavailable: 'Log unavailable',
}

export function withUnit(key: string, value: number | null | undefined): string {
  if (value == null) return '—'
  const unit = UNITS[key] ?? ''
  if (unit === 'B/s') return bytesPerSecond(value)
  return `${num(value, unit === '%' ? 0 : 2)}${unit === '%' ? '%' : unit ? ` ${unit}` : ''}`
}

export function label(key: string): string {
  return LABELS[key] ?? key.replace(/_/g, ' ')
}
