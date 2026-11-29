import { useState } from 'react'
import { Link } from 'react-router-dom'
import { startRegistration } from '@simplewebauthn/browser'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { SECTIONS } from '../components/Layout.tsx'
import { Card, Empty, Note, PageHeader, Rows } from '../components/ui.tsx'
import { api, post, useLatest } from '../lib/api.ts'
import { ago, dateTime } from '../lib/format.ts'
import { ThresholdTable } from './Signals.tsx'

export function Settings() {
  const s = useLatest().data?.snapshot
  if (!s) return <Empty>No snapshot received yet.</Empty>
  return (
    <>
      <PageHeader title="Settings" subtitle="Live values from the last signed snapshot." />
      <Note>
        Read-only for now. Editing will create a change proposal that you apply on the monitored host with
        <code className="mx-1 font-mono">sudo keepwatch-config apply</code>(milestone M3). The portal never writes to the host.
      </Note>
      <Card title={`Host thresholds · security.json · ${s.config.security?.interface ?? ''}`}>
        <ThresholdTable thresholds={s.config.security?.thresholds} />
      </Card>
      <Card title="Traffic thresholds · traffic.json">
        <ThresholdTable thresholds={s.config.traffic?.thresholds} />
      </Card>
      <Card title="Access · auth.json">
        <Rows
          rows={[
            ['Known SSH addresses', s.config.auth?.known_ssh_ips.join(', ') || 'none'],
            ['Authentik token expiry', s.config.auth?.token_expiry ?? 'unknown'],
          ]}
        />
      </Card>
      <Card title="Display-only policies">
        <Rows
          rows={[
            ['Forwarded client attribution', s.config.traffic?.client_attribution_enabled ? 'enabled' : 'disabled'],
            ['UniFi delivery path', 'immutable (RC8 policy)'],
            ['Release Manager and recovery', 'terminal only'],
          ]}
        />
      </Card>
    </>
  )
}

export function System() {
  const { data } = useLatest()
  const s = data?.snapshot
  const client = useQueryClient()
  const units = Object.entries(s?.views.status?.units ?? {})
  return (
    <>
      <PageHeader title="System & releases" />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="Feed">
          <Rows
            rows={[
              ['Host', data?.hostId ?? 'unknown'],
              ['Feed key', data?.keyId ?? 'unknown'],
              ['Last sequence', data?.seq ?? '—'],
              ['Generated', s ? `${dateTime(s.generated_at)} (${ago(data?.age)})` : 'never'],
              ['Dead-man watch', data?.watch.silent ? 'alerting — feed silent' : `armed · ${data?.watch.silenceSeconds ?? '?'} s`],
            ]}
          />
        </Card>
        <Card title="Release">
          <Rows
            rows={[
              ['Version', s?.views.version?.version ?? 'unknown'],
              ['Commit', s?.views.version?.commit ?? 'unknown'],
              ['Metadata', s?.views.version?.metadata ?? 'unknown'],
            ]}
          />
        </Card>
      </div>
      <Card title="Units and timers">
        {units.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <tbody>
                {units.map(([name, u]) => (
                  <tr key={name} className="border-t border-line">
                    <td className="py-2 font-mono">{name}</td>
                    <td className="py-2 font-mono text-muted">
                      {u.ActiveState ?? u.status ?? 'UNKNOWN'}
                      {u.SubState ? ` · ${u.SubState}` : ''}
                    </td>
                    <td className="py-2 font-mono text-muted">{u.Result ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>No unit status in the latest snapshot.</Empty>
        )}
        <span className="text-xs text-muted">Inactive oneshot services between timer runs are normal.</span>
      </Card>
      <Card title="Doctor">
        <pre className="max-h-96 overflow-auto rounded-lg bg-sunken p-3 font-mono text-xs">{JSON.stringify(s?.views.doctor ?? {}, null, 2)}</pre>
      </Card>
      <AddPasskey />
      <button
        type="button"
        onClick={async () => {
          await post('/auth/logout', {})
          void client.invalidateQueries()
        }}
        className="min-h-12 self-start rounded-lg border border-line px-5"
      >
        Sign out
      </button>
    </>
  )
}

export function Audit() {
  const { data } = useQuery({
    queryKey: ['audit'],
    queryFn: () => api<{ entries: { id: number; ts: number; action: string; detail: string | null }[] }>('/api/audit'),
  })
  return (
    <>
      <PageHeader title="Audit log" subtitle="Sign-ins, acknowledgements and watch alerts in this portal." />
      <Card>
        {data?.entries.length ? (
          <Rows rows={data.entries.map((e) => [`${dateTime(e.ts)}`, `${e.action}${e.detail ? ` · ${e.detail}` : ''}`])} />
        ) : (
          <Empty>No entries yet.</Empty>
        )}
      </Card>
    </>
  )
}

export function More() {
  return (
    <>
      <PageHeader title="More" />
      <Card>
        <ul className="flex flex-col divide-y divide-line">
          {SECTIONS.map((s) => (
            <li key={s.to}>
              <Link to={s.to} className="flex min-h-12 items-center justify-between">
                {s.label}
                <span aria-hidden="true" className="text-muted">
                  ›
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </>
  )
}

function AddPasskey() {
  const [message, setMessage] = useState<string | null>(null)
  const [label, setLabel] = useState('')
  async function add() {
    setMessage(null)
    try {
      const options = await post<Parameters<typeof startRegistration>[0]['optionsJSON']>('/auth/register/options', {})
      const response = await startRegistration({ optionsJSON: options })
      await post('/auth/register/verify', { response, label: label || 'Additional passkey' })
      setMessage('Passkey added.')
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not add passkey')
    }
  }
  return (
    <Card title="Passkeys">
      <p className="text-sm text-muted">Add a passkey on this device, for example your phone after signing in with a recovery code.</p>
      <div className="flex flex-wrap gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1.5 text-sm">
          Label
          <input value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} className="min-h-11 rounded-lg border border-line bg-sunken px-3" />
        </label>
        <button type="button" onClick={add} className="min-h-11 self-end rounded-lg bg-accent px-4 font-semibold text-accent-ink">
          Add passkey
        </button>
      </div>
      {message && <p role="status" className="text-sm text-muted">{message}</p>}
    </Card>
  )
}
