import { useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { createBrowserRouter, Navigate, useLocation, type RouteObject } from 'react-router'
import { DATABASE_CLAIMED } from '../shared/fingerprint.ts'
import { NOT_CONFIGURED } from '../shared/keys.ts'
import { ApiRequestError } from './lib/api.ts'
import { useBootstrap } from './lib/bootstrap.ts'
import NotFoundPage from './pages/NotFoundPage.tsx'
import { DatabaseClaimedPage, NotConfiguredPage } from './pages/RefusedPage.tsx'
import { AppShell } from './shell/AppShell.tsx'
import { MORE_PATH, NAV, type NavEntry } from './shell/nav.ts'
import { useShell } from './shell/useShell.ts'
import { Button, EmptyState, useToast } from './ui/index.ts'

type PageModule = { default: ComponentType }

function page(title: string, load: () => Promise<PageModule>, guard?: NavEntry): Pick<RouteObject, 'handle' | 'lazy'> {
  return {
    handle: { title },
    lazy: async () => {
      const Page = (await load()).default
      return { Component: guard ? () => <Guarded entry={guard} Page={Page} /> : Page }
    },
  }
}

/**
 * A section the viewer cannot see, by role or by a switched-off module, reads
 * as a missing page. A section that goes away while the person is on it, such
 * as one the owner just switched off, moves them to Today instead.
 */
function Guarded({ entry, Page }: { entry: NavEntry; Page: ComponentType }) {
  const shell = useShell()
  const visible = shell.entries.includes(entry)
  const [wasVisible] = useState(visible)
  if (visible) return <Page />
  return wasVisible ? <Gone entry={entry} /> : <NotFoundPage />
}

function Gone({ entry }: { entry: NavEntry }) {
  const toast = useToast()
  useEffect(() => {
    toast({ message: `${entry.label} is no longer available.` })
  }, [toast, entry])
  return <Navigate to="/" replace />
}

type Stage = 'signed_out' | 'setup' | 'app'

const HOME: Record<Stage, string> = { signed_out: '/sign-in', setup: '/setup', app: '/' }

/**
 * Shows its children only at the stage they belong to. A signed-out person
 * goes to the sign-in page, the owner of a fresh deployment goes to the
 * wizard, and everyone else goes to the app.
 */
function Gate({ stage, children }: { stage: Stage; children: ReactNode }) {
  const { data, isPending, isError, error, refetch } = useBootstrap()
  const location = useLocation()

  if (isPending) return null
  if (error instanceof ApiRequestError && error.code === DATABASE_CLAIMED) return <DatabaseClaimedPage />
  if (error instanceof ApiRequestError && error.code === NOT_CONFIGURED) return <NotConfiguredPage message={error.message} />
  if (isError || !data) {
    return (
      <EmptyState title="The app could not load" action={<Button onClick={() => void refetch()}>Try again</Button>}>
        Check your connection, then try again.
      </EmptyState>
    )
  }

  const actual: Stage = !data.viewer && !data.device ? 'signed_out' : data.setup ? 'app' : 'setup'
  if (actual === stage) return children

  // Signing in returns the person to the page they asked for.
  const wanted = location.pathname + location.search
  const returning = actual === 'signed_out' && stage === 'app' && wanted !== '/'
  return <Navigate to={returning ? `/sign-in?return=${encodeURIComponent(wanted)}` : HOME[actual]} replace />
}

const sections: RouteObject[] = NAV.map((entry) =>
  entry.path === '/'
    ? { index: true, ...page(entry.label, entry.load, entry) }
    : { path: `${entry.path}/*`, ...page(entry.label, entry.load, entry) },
)

function gated(stage: Stage, load: () => Promise<PageModule>): Pick<RouteObject, 'lazy'> {
  return {
    lazy: async () => {
      const Page = (await load()).default
      return {
        Component: () => (
          <Gate stage={stage}>
            <Page />
          </Gate>
        ),
      }
    },
  }
}

export const router = createBrowserRouter([
  { path: '/sign-in', HydrateFallback: () => null, ...gated('signed_out', () => import('./pages/SignIn/SignInPage.tsx')) },
  { path: '/setup', HydrateFallback: () => null, ...gated('setup', () => import('./pages/Setup/SetupPage.tsx')) },
  {
    element: (
      <Gate stage="app">
        <AppShell />
      </Gate>
    ),
    HydrateFallback: () => null,
    children: [
      ...sections,
      { path: MORE_PATH, ...page('More', () => import('./pages/MorePage.tsx')) },
      { path: '/day/:date', ...page('Day', () => import('./pages/Today/DayPage.tsx')) },
      // The browser tests build with `--mode e2e` and exercise the shared components here; production leaves the page out.
      ...(import.meta.env.DEV || import.meta.env.MODE === 'e2e'
        ? [{ path: '/dev/ui', ...page('Components', () => import('./pages/ComponentsPage.tsx')) }]
        : []),
      { path: '*', element: <NotFoundPage />, handle: { title: 'Page not found' } },
    ],
  },
])
