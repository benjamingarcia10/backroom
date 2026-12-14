import type { ComponentType } from 'react'
import { createBrowserRouter, type RouteObject } from 'react-router'
import NotFoundPage from './pages/NotFoundPage.tsx'
import { AppShell } from './shell/AppShell.tsx'
import { MORE_PATH, NAV, type NavEntry } from './shell/nav.ts'
import { useShell } from './shell/useShell.ts'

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

/** A section the viewer cannot see, by role or by a switched-off module, reads as a missing page. */
function Guarded({ entry, Page }: { entry: NavEntry; Page: ComponentType }) {
  const shell = useShell()
  if (shell.loading) return null
  return shell.entries.includes(entry) ? <Page /> : <NotFoundPage />
}

const sections: RouteObject[] = NAV.map((entry) =>
  entry.path === '/'
    ? { index: true, ...page(entry.label, entry.load, entry) }
    : { path: `${entry.path}/*`, ...page(entry.label, entry.load, entry) },
)

export const router = createBrowserRouter([
  {
    element: <AppShell />,
    HydrateFallback: () => null,
    children: [
      ...sections,
      { path: MORE_PATH, ...page('More', () => import('./pages/MorePage.tsx')) },
      { path: '/dev/ui', ...page('Components', () => import('./pages/ComponentsPage.tsx')) },
      { path: '*', element: <NotFoundPage />, handle: { title: 'Page not found' } },
    ],
  },
])
