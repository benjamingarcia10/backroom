import './styles/tokens.css'
import './styles/base.css'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router'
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
