import { BrowserRouter } from 'react-router-dom';
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from './lib/queryClient'
import { supabase } from './lib/supabaseClient'
import './styles/variables.css'
import './styles/buttons.css'
import './styles/forms.css'
import './styles/layout.css'
import './styles/pageStyles'
import App from './App.tsx'
import ErrorBoundary from './components/ErrorBoundary/ErrorBoundary'
import { installGlobalErrorHandlers } from './lib/globalErrors'
import { hideSplashWhenReady, setUpNativeShell } from './lib/native'
import NoticeHost from './components/NoticeHost/NoticeHost'
import UpdateGate from './components/UpdateGate/UpdateGate'
import { applyDownloadedUpdate, confirmAppLoaded } from './lib/appUpdates'

installGlobalErrorHandlers()
setUpNativeShell()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </BrowserRouter>
      {/* Outside the boundary so popups still work if a page crashes. */}
      <NoticeHost />
      {/* iPhone app: live updates and the "Update Billio" screen. */}
      <UpdateGate />
    </QueryClientProvider>
  </StrictMode>,
)


// A different person signed in, or nobody is: forget everything the previous
// account loaded. Signing out from the computer sidebar doesn't reload the
// page, and cached data isn't keyed by account (e.g. "coach-identity"), so the
// next account would otherwise see the previous one's name and details for up
// to 5 minutes. Refreshing a token for the same person keeps the cache.
let signedInAs: string | null | undefined
supabase.auth.onAuthStateChange((event, session) => {
  const userId = session?.user?.id ?? null
  if (event === 'SIGNED_OUT' || (signedInAs !== undefined && userId !== signedInAs)) {
    queryClient.clear()
  }
  signedInAs = userId
})

// iPhone app: if a live update was downloaded earlier, switch to it now,
// under the launch screen (lib/appUpdates.ts). Otherwise fade the launch
// screen once the first screen has drawn, and confirm this version of the web
// code started fine (a live update that never gets this far is rolled back).
applyDownloadedUpdate().then((switching) => {
  if (switching) return
  hideSplashWhenReady()
  confirmAppLoaded()
})
