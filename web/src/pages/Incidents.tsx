import { useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Badge, Card, Empty, Note, PageHeader, Rows } from '../components/ui.tsx'
import { api, post, useIncidents, useLatest, type Incident } from '../lib/api.ts'
import { ago, dateTime, label, withUnit } from '../lib/format.ts'

function status(i: Incident) {
  if (i.closed_at) return 'OK' as const
  return i.level === 'critical' ? ('CRITICAL' as const) : ('WARNING' as const)
}

export function Incidents() {
  const [params, setParams] = useSearchParams()
  const requestedFilter = params.get('status')
  const filter = requestedFilter === 'open' || requestedFilter === 'all' ? requestedFilter : 'needs-review'
  const { data } = useIncidents(filter)

  return (
    <>
      <PageHeader title="Incidents" subtitle="Derived from Keepwatch's persisted alerts in each snapshot.">
        <div role="group" aria-label="Filter" className="flex gap-2">
          {(['needs-review', 'open', 'all'] as const).map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => setParams(f === 'needs-review' ? {} : { status: f })}
              className={`min-h-10 rounded-lg border px-4 text-sm ${filter === f ? 'border-accent bg-ok-bg' : 'border-line bg-panel text-muted'}`}
            >
              {f === 'needs-review' ? 'Needs review' : f === 'open' ? 'Open' : 'All'}
            </button>
          ))}
        </div>
      </PageHeader>
      <Card>
        {data?.incidents.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="text-left text-xs text-muted">
                <tr>
                  <th className="py-2 font-semibold">Status</th>
                  <th className="py-2 font-semibold">Signal</th>
                  <th className="py-2 font-semibold">Opened</th>
                  <th className="py-2 font-semibold">Closed</th>
                  <th className="py-2 font-semibold">Peak</th>
                </tr>
              </thead>
              <tbody>
                {data.incidents.map((i) => (
                  <tr key={i.id} className="border-t border-line">
                    <td className="py-2.5">
                      {i.closed_at ? <span className="text-xs text-muted">RECOVERED</span> : <Badge status={status(i)} />}
                    </td>
                    <td className="py-2.5">
                      <Link to={`/incidents/${i.id}`} className="text-accent">
                        {i.source === 'security' ? 'Host' : 'Traffic'} · {label(i.key)}
                      </Link>
                      {i.acks ? <span className="ml-2 text-xs text-muted">acknowledged</span> : null}
                    </td>
                    <td className="py-2.5 font-mono">{dateTime(i.opened_at)}</td>
                    <td className="py-2.5 font-mono">{i.closed_at ? dateTime(i.closed_at) : '—'}</td>
                    <td className="py-2.5 font-mono">{withUnit(i.key, i.peak)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>{filter === 'needs-review' ? 'No incidents need review.' : filter === 'open' ? 'No open incidents.' : 'No incidents recorded yet.'}</Empty>
        )}
      </Card>
    </>
  )
}

export function IncidentDetail() {
  const { id } = useParams()
  const client = useQueryClient()
  const [text, setText] = useState('')
  const { data: latest } = useLatest()
  const { data } = useQuery({
    queryKey: ['incident', id],
    queryFn: () =>
      api<{ incident: Incident; notes: { id: number; created_at: number; kind: string; text: string }[] }>(`/api/incidents/${id}`),
  })
  const add = useMutation({
    mutationFn: (body: { kind: 'ack' | 'note'; text?: string }) => post(`/api/incidents/${id}/notes`, body),
    onSuccess: (_, body) => {
      if (body.kind === 'note') setText('')
      void client.invalidateQueries({ queryKey: ['incident', id] })
      void client.invalidateQueries({ queryKey: ['incidents'] })
    },
  })

  if (!data) return <p className="text-muted">Loading…</p>
  const i = data.incident
  const acknowledgement = data.notes.find((entry) => entry.kind === 'ack')
  const notes = data.notes.filter((entry) => entry.kind === 'note' && entry.text.trim())
  const thresholds = (i.source === 'security' ? latest?.snapshot?.config.security : latest?.snapshot?.config.traffic)?.thresholds[i.key]

  return (
    <>
      <Link to="/incidents" className="min-h-11 content-center text-sm text-accent">
        ← Incidents
      </Link>
      <PageHeader title={`${i.source === 'security' ? 'Host' : 'Traffic'} · ${label(i.key)}`} subtitle={`Incident #${i.id}`}>
        {i.closed_at ? <span className="text-sm text-muted">Recovered {dateTime(i.closed_at)}</span> : <Badge status={status(i)} />}
      </PageHeader>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="Details">
          <Rows
            rows={[
              ['Opened', dateTime(i.opened_at)],
              ['Last seen in a snapshot', `${dateTime(i.last_seen)} (${ago((latest?.now ?? i.last_seen) - i.last_seen)})`],
              ['Acknowledgement', acknowledgement ? dateTime(acknowledgement.created_at) : 'Pending review'],
              ['Peak', withUnit(i.key, i.peak)],
              ['Warning / critical', thresholds ? `${withUnit(i.key, thresholds.warning)} / ${withUnit(i.key, thresholds.critical)}` : 'unknown'],
              ['Recovers below', thresholds ? `${withUnit(i.key, thresholds.recovery)} for ${thresholds.seconds ?? '?'} s` : 'unknown'],
              ['Coverage', i.partial ? 'partial — values may undercount' : 'complete'],
            ]}
          />
          <Note>Acknowledge an incident to clear it from Needs review. The incident stays open until the monitored signal recovers.</Note>
        </Card>
        <Card title="Notes">
          {notes.length ? (
            <ul className="flex flex-col gap-2 text-sm">
              {notes.map((n) => (
                <li key={n.id} className="rounded-lg border border-line bg-sunken p-3">
                  <span className="text-xs text-muted">
                    {dateTime(n.created_at)}
                  </span>
                  <p className="mt-1 whitespace-pre-wrap">{n.text}</p>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>No notes yet.</Empty>
          )}
          <label className="flex flex-col gap-1.5 text-sm">
            Add a note
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={2000}
              className="min-h-20 rounded-lg border border-line bg-sunken p-3"
            />
          </label>
          {add.isError && <p role="alert" className="text-sm text-warn">Could not save the incident update. Try again.</p>}
          <div className="flex gap-2">
            <button
              type="button"
              disabled={!text.trim() || add.isPending}
              onClick={() => add.mutate({ kind: 'note', text })}
              className="min-h-12 flex-1 rounded-lg border border-line bg-panel font-semibold disabled:opacity-50"
            >
              Add note
            </button>
            <button
              type="button"
              disabled={Boolean(acknowledgement) || add.isPending}
              onClick={() => add.mutate({ kind: 'ack' })}
              className="min-h-12 flex-1 rounded-lg bg-accent font-semibold text-accent-ink disabled:opacity-50"
            >
              {acknowledgement ? 'Acknowledged' : 'Acknowledge'}
            </button>
          </div>
        </Card>
      </div>
    </>
  )
}
