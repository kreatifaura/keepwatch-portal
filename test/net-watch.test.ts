import { describe, expect, it } from 'vitest'
import { kvGet, kvSet } from '../server/db.ts'
import { ipAllowed } from '../server/net.ts'
import { checkWatch } from '../server/watch.ts'
import { memoryDb, signer } from './helpers.ts'

describe('ipAllowed', () => {
  it('matches exact addresses and CIDRs', () => {
    expect(ipAllowed('198.51.100.10', ['198.51.100.10'])).toBe(true)
    expect(ipAllowed('198.51.100.11', ['198.51.100.10'])).toBe(false)
    expect(ipAllowed('100.101.102.103', ['100.64.0.0/10'])).toBe(true)
    expect(ipAllowed('100.128.0.1', ['100.64.0.0/10'])).toBe(false)
    expect(ipAllowed(null, ['0.0.0.0/0'])).toBe(false)
    expect(ipAllowed('1.2.3.4', [])).toBe(false)
  })
})

describe('dead-man watch', () => {
  const cfg = signer().cfg

  it('alerts once when silent and once when resumed', async () => {
    const db = memoryDb()
    const sent: string[] = []
    const send = async (t: string) => {
      sent.push(t)
      return true
    }

    await checkWatch(db, cfg, send, 1100, 1000)
    expect(sent).toHaveLength(0)

    await checkWatch(db, cfg, send, 1200, 1000)
    await checkWatch(db, cfg, send, 1300, 1000)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('no valid snapshot from example-host')

    kvSet(db, 'last_accepted_at', '1290')
    await checkWatch(db, cfg, send, 1300, 1000)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toContain('resumed')
    expect(kvGet(db, 'watch_alerted')).toBe('0')
  })

  it('retries when delivery fails', async () => {
    const db = memoryDb()
    let attempts = 0
    const send = async () => {
      attempts += 1
      return false
    }
    await checkWatch(db, cfg, send, 1200, 1000)
    await checkWatch(db, cfg, send, 1215, 1000)
    expect(attempts).toBe(2)
    expect(kvGet(db, 'watch_alerted')).toBeUndefined()
  })
})
