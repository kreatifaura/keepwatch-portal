import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig, type Config } from '../server/config.ts'
import { openDbAt, type DB } from '../server/db.ts'

export const FIXTURES = join(import.meta.dirname, 'fixtures')
export const FIXTURE_NOW = 1795075200

export function config(publicKeyPem: string, extra: Record<string, string> = {}): Config {
  return loadConfig({
    FEED_PUBLIC_KEY: publicKeyPem,
    FEED_HOST_ID: 'example-host',
    INGEST_ALLOWED_IPS: '198.51.100.10',
    TRUST_PROXY: 'true',
    PORTAL_ORIGINS: 'https://portal.example.test,https://portal-host.tailnet.example.ts.net',
    DATA_DIR: '/nonexistent',
    ...extra,
  })
}

export function fixtureConfig(extra: Record<string, string> = {}): Config {
  return config(readFileSync(join(FIXTURES, 'feed.pub.pem'), 'utf8'), extra)
}

export function fixtureEnvelope(): string {
  return readFileSync(join(FIXTURES, 'envelope.json'), 'utf8')
}

export function memoryDb(): DB {
  return openDbAt(':memory:')
}

export interface TestSigner {
  cfg: Config
  envelope: (payload: Record<string, unknown>) => string
  privateKey: KeyObject
}

export function signer(extra: Record<string, string> = {}): TestSigner {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const cfg = config(pem, extra)
  return {
    cfg,
    privateKey,
    envelope(payload) {
      const bytes = Buffer.from(JSON.stringify(payload))
      return JSON.stringify({
        schema: 'keepwatch-portal-snapshot/1',
        key_id: cfg.feedKeyId,
        payload: bytes.toString('base64'),
        signature: sign(null, bytes, privateKey).toString('base64'),
      })
    },
  }
}

export function payload(seq: number, generatedAt: number, overrides: Record<string, unknown> = {}) {
  return {
    schema: 'keepwatch-portal-snapshot/1',
    host_id: 'example-host',
    seq,
    generated_at: generatedAt,
    release: { version: '1.6.0' },
    views: {
      security: { state: 'AVAILABLE', active: {} },
      traffic: { state: 'AVAILABLE', active: {} },
    },
    live: { cpu: 20, memory: 60 },
    config: { security: null, traffic: null, auth: null },
    ...overrides,
  }
}
