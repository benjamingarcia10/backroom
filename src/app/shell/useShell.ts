import { useMemo } from 'react'
import { useQueries } from '@tanstack/react-query'
import type { BusinessSummary, DeviceSummary, Viewer } from '../../shared/api.ts'
import { useSession } from '../lib/bootstrap.ts'
import { phoneNav, visibleNav, type NavEntry, type PhoneNav } from './nav.ts'

export interface Shell {
  business: BusinessSummary
  viewer: Viewer
  /** Set on a shared store device, where nobody is signed in. */
  device: DeviceSummary | null
  entries: NavEntry[]
  phone: PhoneNav
}

/** What the signed-in person can see, worked out once for the sidebar, the tab bar and the More page. */
export function useShell(): Shell {
  const { business, viewer, device } = useSession()
  return useMemo(() => {
    const entries = visibleNav({ role: viewer.role, modules: business.modules })
    return { business, viewer, device, entries, phone: phoneNav(entries) }
  }, [business, viewer, device])
}

const BADGE_REFRESH_MS = 60_000

/** The count for each visible entry that has a badge, by entry id. Zero and unknown counts are left out. */
export function useNavBadges(entries: readonly NavEntry[]): Map<string, number> {
  const withBadge = entries.filter((entry) => entry.badge)
  const results = useQueries({
    queries: withBadge.map((entry) => ({
      queryKey: entry.badge?.queryKey ?? [],
      queryFn: () => entry.badge?.queryFn() ?? Promise.resolve({ count: 0 }),
      staleTime: 30_000,
      refetchInterval: BADGE_REFRESH_MS,
    })),
  })
  const counts = new Map<string, number>()
  withBadge.forEach((entry, index) => {
    const count = results[index]?.data?.count ?? 0
    if (count > 0) counts.set(entry.id, count)
  })
  return counts
}
