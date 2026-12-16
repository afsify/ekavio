import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './index.css'
import App from './App.tsx'
import { useAppStore } from './store/useAppStore.ts'

import { shouldRetryQuery } from './api/rateLimit'

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: shouldRetryQuery } } })
useAppStore.subscribe((session, previous) => {
  const logoutStarted = session.logoutStatus === 'pending' && previous.logoutStatus === 'idle'
  const refreshRejected = previous.isAuthenticated && !session.isAuthenticated && session.reauthenticationRequired
  if (logoutStarted || refreshRejected) queryClient.clear()
})

void useAppStore.getState().bootstrapSession()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
)
