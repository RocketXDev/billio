import { BrowserRouter } from 'react-router-dom';
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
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
import { OFFLINE_CACHE_MAX_AGE, forgetOfflineData, offlinePersister, shouldSaveOffline, storedUserId } from './lib/offline'
import OfflineNotice from './components/OfflineNotice/OfflineNotice'

installGlobalErrorHandlers()
setUpNativeShell()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* The data last loaded is saved on the device and shown offline
        (lib/offline.ts), only ever for the account that saved it. */}
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{
        persister: offlinePersister,
        maxAge: OFFLINE_CACHE_MAX_AGE,
        buster: storedUserId(),
        dehydrateOptions: {
          // Anything with data, including data whose refresh just failed for
          // lack of a connection (otherwise one offline launch empties it).
          shouldDehydrateQuery: (query) => query.state.data !== undefined && shouldSaveOffline(query.queryKey),
        },
      }}
    >
      <BrowserRouter>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </BrowserRouter>
      {/* Outside the boundary so popups still work if a page crashes. */}
      <NoticeHost />
      {/* iPhone app: live updates and the "Update Billio" screen. */}
      <UpdateGate />
      <OfflineNotice />
    </PersistQueryClientProvider>
  </StrictMode>,
)


// A different person signed in, or nobody is: forget everything the previous
// account loaded. Signing out from the computer sidebar doesn't reload the
// page, and cached data isn't keyed by account (e.g. "coach-identity"), so the
// next account would otherwise see the previous one's name and details for up
// to 5 minutes. Refreshing a token for the same person keeps the cache.
//
// Offline, an expired token reads as "no session" without anyone signing out:
// the saved session's user counts as still signed in (lib/offline.ts), so
// coming back online doesn't wipe what was saved for offline use.
let signedInAs: string | null | undefined
supabase.auth.onAuthStateChange((event, session) => {
  const userId = session?.user?.id ?? (event === 'SIGNED_OUT' ? null : storedUserId() || null)
  if (event === 'SIGNED_OUT' || (signedInAs !== undefined && userId !== signedInAs)) {
    queryClient.clear()
    forgetOfflineData()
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
