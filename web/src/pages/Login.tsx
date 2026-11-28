import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { api, post } from '../lib/api.ts'
import { ThemeToggle } from '../components/ThemeToggle.tsx'

interface AuthState {
  authenticated: boolean
  registered: boolean
  anyRegistered: boolean
  setupAvailable: boolean
  host: string
  timeZone?: string
  locale?: string
}

export function useAuthState() {
  return useQuery({ queryKey: ['auth'], queryFn: () => api<AuthState>('/auth/state'), staleTime: 60_000 })
}

export function Login({ state }: { state: AuthState }) {
  const client = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [setupToken, setSetupToken] = useState('')
  const [recovery, setRecovery] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)

  const done = () => void client.invalidateQueries()

  async function run(fn: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong')
    } finally {
      setBusy(false)
    }
  }

  const login = () =>
    run(async () => {
      const options = await post<Parameters<typeof startAuthentication>[0]['optionsJSON']>('/auth/login/options', {})
      const response = await startAuthentication({ optionsJSON: options })
      await post('/auth/login/verify', { response })
      done()
    })

  const register = () =>
    run(async () => {
      const options = await post<Parameters<typeof startRegistration>[0]['optionsJSON']>('/auth/register/options', { setupToken })
      const response = await startRegistration({ optionsJSON: options })
      const result = await post<{ recoveryCodes: string[] | null }>('/auth/register/verify', { response, label: 'First passkey' })
      if (result.recoveryCodes) setCodes(result.recoveryCodes)
      else done()
    })

  const useRecovery = () =>
    run(async () => {
      await post('/auth/login/recovery', { code: recovery })
      done()
    })

  if (codes) {
    return (
      <Shell title="Save your recovery codes">
        <p className="text-sm text-muted">
          Each code signs you in once if you lose your passkey. They are shown only now. Store them in your password manager.
        </p>
        <ul className="grid grid-cols-1 gap-2 rounded-lg border border-line bg-sunken p-4 font-mono text-sm sm:grid-cols-2">
          {codes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <button type="button" onClick={done} className="min-h-12 rounded-lg bg-accent px-4 font-semibold text-accent-ink">
          I have saved them
        </button>
      </Shell>
    )
  }

  const recoveryBlock = (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted">
        {state.registered ? 'Lost your passkey? Use a recovery code' : 'Use a recovery code instead'}
      </summary>
      <div className="mt-3 flex flex-col gap-2">
        <label className="flex flex-col gap-1.5">
          Recovery code
          <input
            value={recovery}
            autoComplete="off"
            onChange={(e) => setRecovery(e.target.value)}
            className="min-h-12 rounded-lg border border-line bg-sunken px-3 font-mono uppercase"
          />
        </label>
        <button type="button" disabled={busy || !recovery} onClick={useRecovery} className="min-h-11 rounded-lg border border-line px-4">
          Use code
        </button>
        {!state.registered && (
          <span className="text-xs text-muted">After signing in, add a passkey for {state.host} under System &amp; releases → Passkeys.</span>
        )}
      </div>
    </details>
  )

  if (!state.registered) {
    return (
      <Shell title={`Set up a passkey for ${state.host}`}>
        <p className="text-sm text-muted">Passkeys belong to one address, so each portal address needs its own.</p>
        {state.setupAvailable ? (
          <>
            <p className="text-sm text-muted">Enter the SETUP_TOKEN from Coolify, then create a passkey on this device.</p>
            <label className="flex flex-col gap-1.5 text-sm">
              Setup token
              <input
                type="password"
                autoComplete="off"
                value={setupToken}
                onChange={(e) => setSetupToken(e.target.value)}
                className="min-h-12 rounded-lg border border-line bg-sunken px-3 font-mono"
              />
            </label>
            <button
              type="button"
              disabled={busy || setupToken.length < 24}
              onClick={register}
              className="min-h-12 rounded-lg bg-accent px-4 font-semibold text-accent-ink disabled:opacity-50"
            >
              Create passkey
            </button>
          </>
        ) : (
          <p className="text-sm text-muted">
            {state.anyRegistered
              ? 'No setup token is configured. Sign in with a recovery code, then add a passkey here.'
              : 'No passkey exists and no SETUP_TOKEN is configured. Set SETUP_TOKEN in Coolify and redeploy.'}
          </p>
        )}
        {state.anyRegistered && recoveryBlock}
        {error && <p role="alert" className="text-sm text-crit">{error}</p>}
      </Shell>
    )
  }

  return (
    <Shell title={`Sign in · ${state.host}`}>
      <button type="button" disabled={busy} onClick={login} className="min-h-12 rounded-lg bg-accent px-4 font-semibold text-accent-ink disabled:opacity-50">
        Sign in with passkey
      </button>
      {recoveryBlock}
      {error && <p role="alert" className="text-sm text-crit">{error}</p>}
    </Shell>
  )
}

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <div className="flex w-full max-w-sm flex-col gap-4 rounded-2xl border border-line bg-panel p-6">
        <div className="flex items-center gap-2 text-accent">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6l8-3z" />
          </svg>
          <span className="font-semibold text-ink">Keepwatch</span>
          <span className="ml-auto">
            <ThemeToggle />
          </span>
        </div>
        <h1 className="text-xl font-bold">{title}</h1>
        {children}
      </div>
    </main>
  )
}
