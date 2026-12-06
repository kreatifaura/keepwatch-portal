import { expect, test } from 'vitest'
import { apiApp } from '../server/api.ts'
import { fixtureConfig, memoryDb } from './helpers.ts'

test('acknowledging an open incident clears review once and rejects blank notes', async () => {
  const db = memoryDb()
  try {
    db.prepare(`INSERT INTO incidents (source, key, level, opened_at, last_seen)
                VALUES ('security', 'swap', 'warning', 1, 2)`).run()
    const app = apiApp(db, fixtureConfig(), () => 3)
    const post = (kind: 'ack' | 'note', text?: string) =>
      app.request('/incidents/1/notes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind, text }),
      })
    const list = async (status: string) =>
      (await (await app.request(`/incidents?status=${status}`)).json()).incidents

    expect(await list('needs-review')).toHaveLength(1)
    expect((await post('note', ' \t\n')).status).toBe(400)
    expect((await post('ack')).status).toBe(200)
    expect((await post('ack')).status).toBe(200)
    expect((await post('note', ' Reviewed swap usage. ')).status).toBe(200)

    expect(await list('needs-review')).toEqual([])
    expect(await list('open')).toMatchObject([{ closed_at: null, acks: 1 }])
    const detail = await (await app.request('/incidents/1')).json()
    expect(detail.notes).toMatchObject([
      { kind: 'ack', text: '' },
      { kind: 'note', text: 'Reviewed swap usage.' },
    ])
  } finally {
    db.close()
  }
})
