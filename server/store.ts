import { type DB, kvGet, kvSet, tx } from './db.ts'
import type { Snapshot } from './snapshot.ts'

export type AcceptResult =
  | { status: 'accepted'; seq: number }
  | { status: 'duplicate' }
  | { status: 'replay' }

const INCIDENT_SOURCES = ['security', 'traffic'] as const

interface ActiveIncident {
  level?: unknown
  peak?: unknown
  first_observed?: unknown
  partial?: unknown
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function lastSeq(db: DB): number {
  return Number(kvGet(db, 'last_seq') ?? 0)
}

export function lastAcceptedAt(db: DB): number | null {
  const v = kvGet(db, 'last_accepted_at')
  return v ? Number(v) : null
}

/** Store a verified snapshot. Sequence rules from the snapshot contract. */
export function acceptSnapshot(db: DB, snapshot: Snapshot, raw: string, now: number): AcceptResult {
  return tx(db, () => {
    const last = lastSeq(db)
    if (snapshot.seq === last) return { status: 'duplicate' }
    if (snapshot.seq < last) return { status: 'replay' }

    db.prepare(
      'INSERT INTO snapshots (seq, generated_at, received_at, payload) VALUES (?, ?, ?, ?)',
    ).run(snapshot.seq, snapshot.generated_at, now, raw)

    const insertMetric = db.prepare('INSERT INTO metrics (ts, name, value) VALUES (?, ?, ?)')
    for (const [name, value] of Object.entries(snapshot.live)) {
      insertMetric.run(snapshot.generated_at, `live.${name}`, value)
    }

    updateIncidents(db, snapshot)
    kvSet(db, 'last_seq', String(snapshot.seq))
    kvSet(db, 'last_accepted_at', String(now))
    return { status: 'accepted', seq: snapshot.seq }
  })
}

function updateIncidents(db: DB, snapshot: Snapshot): void {
  const at = snapshot.generated_at

  for (const source of INCIDENT_SOURCES) {
    const view = snapshot.views[source] as
      | { state?: unknown; active?: Record<string, ActiveIncident> }
      | undefined
    if (!view || typeof view !== 'object' || view.state !== 'AVAILABLE') continue
    const active = view.active && typeof view.active === 'object' ? view.active : {}

    const open = db
      .prepare('SELECT id, key FROM incidents WHERE source = ? AND closed_at IS NULL')
      .all(source) as { id: number; key: string }[]
    const openByKey = new Map(open.map((r) => [r.key, r.id]))

    for (const [key, item] of Object.entries(active)) {
      const level = item.level === 'critical' ? 'critical' : 'warning'
      const peak = num(item.peak)
      const partial = item.partial === true ? 1 : 0
      const id = openByKey.get(key)
      if (id === undefined) {
        db.prepare(
          'INSERT INTO incidents (source, key, level, opened_at, peak, partial, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)',
        ).run(source, key, level, num(item.first_observed) ?? at, peak, partial, at)
      } else {
        db.prepare(
          `UPDATE incidents SET
             level = CASE WHEN level = 'critical' THEN 'critical' ELSE ? END,
             peak = CASE WHEN ? IS NULL THEN peak WHEN peak IS NULL OR ? > peak THEN ? ELSE peak END,
             partial = MAX(partial, ?), last_seen = ?
           WHERE id = ?`,
        ).run(level, peak, peak, peak, partial, at, id)
        openByKey.delete(key)
      }
    }

    // Only a readable view showing the alert gone closes an incident.
    for (const id of openByKey.values()) {
      db.prepare('UPDATE incidents SET closed_at = ? WHERE id = ?').run(at, id)
    }
  }
}

export function latestSnapshot(db: DB): { seq: number; received_at: number; snapshot: Snapshot } | null {
  const row = db
    .prepare('SELECT seq, received_at, payload FROM snapshots ORDER BY seq DESC LIMIT 1')
    .get() as { seq: number; received_at: number; payload: string } | undefined
  if (!row) return null
  return { seq: row.seq, received_at: row.received_at, snapshot: JSON.parse(row.payload) as Snapshot }
}

export interface SeriesPoint {
  t: number
  v: number
}

/** Bucketed averages, at most `points` per series. */
export function series(db: DB, name: string, since: number, now: number, points = 360): SeriesPoint[] {
  const bucket = Math.max(30, (now - since) / points)
  const rows = db
    .prepare(
      `SELECT CAST(ts / ? AS INTEGER) * ? AS t, AVG(value) AS v
       FROM metrics WHERE name = ? AND ts >= ? GROUP BY CAST(ts / ? AS INTEGER) ORDER BY t`,
    )
    .all(bucket, bucket, name, since, bucket) as unknown as SeriesPoint[]
  return rows.map((r) => ({ t: Number(r.t), v: Math.round(Number(r.v) * 100) / 100 }))
}

export function prune(db: DB, now: number, snapshotHours: number, metricDays: number): void {
  db.prepare('DELETE FROM snapshots WHERE received_at < ? AND seq < (SELECT MAX(seq) FROM snapshots)').run(
    now - snapshotHours * 3600,
  )
  db.prepare('DELETE FROM metrics WHERE ts < ?').run(now - metricDays * 86400)
  db.prepare('DELETE FROM challenges WHERE expires_at < ?').run(now)
}
