import { useMemo } from 'react'
import type { BusinessSummary, DeviceSummary, PulseResponse, Viewer } from '../../shared/api.ts'
import { useSession } from '../lib/bootstrap.ts'
import { useLastPulse, usePulse } from '../lib/pulse.ts'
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

function badgesFrom(entries: readonly NavEntry[], pulse: PulseResponse | undefined): Map<string, number> {
  const counts = new Map<string, number>()
  for (const entry of entries) {
    const count = entry.badge && pulse?.counts[entry.badge.count]
    if (count) counts.set(entry.id, count)
  }
  return counts
}

/** Polls the pulse and gives each visible entry's count, by entry id. Zero and unknown counts are left out. Call it once, in the shell. */
export function useShellBadges(entries: readonly NavEntry[]): Map<string, number> {
  const areas = useMemo(() => entries.flatMap((entry) => (entry.badge ? [entry.badge] : [])), [entries])
  return badgesFrom(entries, usePulse(areas))
}

/** Each visible entry's count from the pulse the shell last read, for a page that lists entries. */
export function useNavBadges(entries: readonly NavEntry[]): Map<string, number> {
  return badgesFrom(entries, useLastPulse())
}
