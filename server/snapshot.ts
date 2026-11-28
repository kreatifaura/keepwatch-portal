import { verify, type KeyObject } from 'node:crypto'
import { z } from 'zod'

export const SCHEMA = 'keepwatch-portal-snapshot/1'
export const MAX_ENVELOPE = 2 * 1024 * 1024
export const MAX_PAYLOAD = 1024 * 1024

const envelopeSchema = z.object({
  schema: z.literal(SCHEMA),
  key_id: z.string().regex(/^[0-9a-f]{16}$/),
  payload: z.string().max(Math.ceil((MAX_PAYLOAD * 4) / 3) + 4),
  signature: z.string().max(100),
})

const threshold = z.object({
  warning: z.number().optional(),
  critical: z.number().optional(),
  recovery: z.number().optional(),
  seconds: z.number().optional(),
})

export const payloadSchema = z.object({
  schema: z.literal(SCHEMA),
  host_id: z.string(),
  seq: z.number().int().positive(),
  generated_at: z.number().finite(),
  release: z.unknown().optional(),
  views: z.record(z.string(), z.unknown()),
  live: z.record(z.string(), z.number().finite()),
  config: z.object({
    security: z
      .object({
        interface: z.string().nullable(),
        network_floor_bytes_per_second: z.number().nullable(),
        thresholds: z.record(z.string(), threshold),
      })
      .nullable(),
    traffic: z
      .object({
        max_read_bytes: z.number().nullable(),
        thresholds: z.record(z.string(), threshold),
        client_attribution_enabled: z.boolean(),
      })
      .nullable(),
    auth: z
      .object({
        known_ssh_ips: z.array(z.string()),
        token_expiry: z.string().nullable(),
      })
      .nullable(),
  }),
})

export type Snapshot = z.infer<typeof payloadSchema>

export type VerifyResult =
  | { ok: true; snapshot: Snapshot; raw: string }
  | { ok: false; status: 400 | 401 | 409 | 413; reason: string }

export interface VerifyOptions {
  key: KeyObject
  keyId: string
  hostId: string
  now: number
  maxSkew: number
}

const B64 = /^[A-Za-z0-9+/]*={0,2}$/

/** Verify an ingest envelope. Pure: sequence handling is the caller's job. */
export function verifyEnvelope(body: string, opts: VerifyOptions): VerifyResult {
  if (Buffer.byteLength(body) > MAX_ENVELOPE) {
    return { ok: false, status: 413, reason: 'too_large' }
  }

  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    return { ok: false, status: 400, reason: 'malformed' }
  }

  const envelope = envelopeSchema.safeParse(json)
  if (!envelope.success) return { ok: false, status: 400, reason: 'malformed' }

  const { key_id, payload, signature } = envelope.data
  if (key_id !== opts.keyId) return { ok: false, status: 401, reason: 'unknown_key' }
  if (!B64.test(payload) || !B64.test(signature)) {
    return { ok: false, status: 400, reason: 'malformed' }
  }

  const bytes = Buffer.from(payload, 'base64')
  const sig = Buffer.from(signature, 'base64')
  if (bytes.length > MAX_PAYLOAD) return { ok: false, status: 413, reason: 'too_large' }
  if (sig.length !== 64) return { ok: false, status: 401, reason: 'signature' }

  let valid = false
  try {
    valid = verify(null, bytes, opts.key, sig)
  } catch {
    valid = false
  }
  if (!valid) return { ok: false, status: 401, reason: 'signature' }

  const raw = bytes.toString('utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, status: 400, reason: 'malformed' }
  }

  const result = payloadSchema.safeParse(parsed)
  if (!result.success) return { ok: false, status: 400, reason: 'schema' }

  const snapshot = result.data
  if (snapshot.host_id !== opts.hostId) return { ok: false, status: 401, reason: 'host' }
  if (Math.abs(opts.now - snapshot.generated_at) > opts.maxSkew) {
    return { ok: false, status: 409, reason: 'stale' }
  }

  return { ok: true, snapshot, raw }
}
