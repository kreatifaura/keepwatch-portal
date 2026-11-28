import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

export type DB = DatabaseSync

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS snapshots (
  seq INTEGER PRIMARY KEY,
  generated_at REAL NOT NULL,
  received_at REAL NOT NULL,
  payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS metrics (
  ts REAL NOT NULL,
  name TEXT NOT NULL,
  value REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS metrics_name_ts ON metrics(name, ts);
CREATE TABLE IF NOT EXISTS incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  key TEXT NOT NULL,
  level TEXT NOT NULL,
  opened_at REAL NOT NULL,
  closed_at REAL,
  peak REAL,
  partial INTEGER NOT NULL DEFAULT 0,
  last_seen REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS incidents_open ON incidents(source, key, closed_at);
CREATE TABLE IF NOT EXISTS incident_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id INTEGER NOT NULL REFERENCES incidents(id),
  created_at REAL NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('ack', 'note')),
  text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS credentials (
  id TEXT PRIMARY KEY,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT,
  label TEXT,
  created_at REAL NOT NULL,
  last_used REAL
);
CREATE TABLE IF NOT EXISTS recovery_codes (hash TEXT PRIMARY KEY, used_at REAL);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  created_at REAL NOT NULL,
  last_seen REAL NOT NULL,
  method TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS challenges (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  purpose TEXT NOT NULL,
  expires_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS probes (
  host TEXT PRIMARY KEY,
  checked_at REAL NOT NULL,
  result TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts REAL NOT NULL,
  action TEXT NOT NULL,
  detail TEXT
);
`

export function openDb(dataDir: string): DB {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  return openDbAt(join(dataDir, 'portal.sqlite'))
}

export function openDbAt(path: string): DB {
  const db = new DatabaseSync(path)
  db.exec(SCHEMA)
  migrate(db)
  return db
}

function migrate(db: DB): void {
  const columns = db.prepare('PRAGMA table_info(credentials)').all() as { name: string }[]
  if (!columns.some((c) => c.name === 'rp_id')) {
    db.exec('ALTER TABLE credentials ADD COLUMN rp_id TEXT')
  }
}

export function kvGet(db: DB, key: string): string | undefined {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  return row?.value
}

export function kvSet(db: DB, key: string, value: string): void {
  db.prepare(
    'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value)
}

export function audit(db: DB, action: string, detail?: string): void {
  db.prepare('INSERT INTO audit (ts, action, detail) VALUES (?, ?, ?)').run(
    Date.now() / 1000,
    action,
    detail ?? null,
  )
}

export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}
