import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './index.css'
import './lib/theme.ts'
import { Layout } from './components/Layout.tsx'
import { ApiError, useLiveUpdates } from './lib/api.ts'
import { setDisplay } from './lib/format.ts'
import { Audit, More, Settings, System } from './pages/Admin.tsx'
import { IncidentDetail, Incidents } from './pages/Incidents.tsx'
import { Login, useAuthState } from './pages/Login.tsx'
import { Overview } from './pages/Overview.tsx'
import { Bans } from './pages/Bans.tsx'
import { Exposure } from './pages/Exposure.tsx'
import { Access, Backups, Delivery, Host, Network, Traffic } from './pages/Signals.tsx'

const client = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, err) => !(err instanceof ApiError && err.status === 401) && count < 2,
    },
  },
})

function App() {
  const { data: auth, isLoading, error } = useAuthState()
  useLiveUpdates(Boolean(auth?.authenticated))

  if (auth) setDisplay(auth.timeZone, auth.locale)
  if (isLoading) return null
  if (error || !auth) return <p className="p-6 text-crit">Portal unreachable.</p>
  if (!auth.authenticated) return <Login state={auth} />

  return (
    <Layout>
      <Routes>
        <Route path="/" element={<Overview />} />
        <Route path="/incidents" element={<Incidents />} />
        <Route path="/incidents/:id" element={<IncidentDetail />} />
        <Route path="/host" element={<Host />} />
        <Route path="/traffic" element={<Traffic />} />
        <Route path="/access" element={<Access />} />
        <Route path="/bans" element={<Bans />} />
        <Route path="/exposure" element={<Exposure />} />
        <Route path="/network" element={<Network />} />
        <Route path="/backups" element={<Backups />} />
        <Route path="/delivery" element={<Delivery />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/system" element={<System />} />
        <Route path="/audit" element={<Audit />} />
        <Route path="/more" element={<More />} />
        <Route path="*" element={<Overview />} />
      </Routes>
    </Layout>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
