import './lib/jitless.ts'
import './styles/tokens.css'
import './styles/base.css'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router'
import { MODULE_OFF_EVENT, SIGNED_OUT_EVENT } from './lib/api.ts'
import { bootstrapQuery } from './lib/bootstrap.ts'
import { applyTheme } from './lib/theme.ts'
import { router } from './routes.tsx'
import { ToastProvider } from './ui/index.ts'

applyTheme()

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } },
})
// Starts the first API call before React renders, so the shell has its data sooner.
void queryClient.prefetchQuery(bootstrapQuery)
// The next bootstrap answer has no viewer, and the router then shows the sign-in page.
window.addEventListener(SIGNED_OUT_EVENT, () => void queryClient.invalidateQueries({ queryKey: bootstrapQuery.queryKey }))
// The next bootstrap answer leaves the section out, and the router then moves the person to Today.
window.addEventListener(MODULE_OFF_EVENT, () => void queryClient.invalidateQueries({ queryKey: bootstrapQuery.queryKey }))

const root = document.getElementById('root')
if (!root) throw new Error('index.html has no #root element')

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
)
