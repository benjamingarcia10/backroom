import { useMemo } from 'react'
import type { BusinessSummary, Viewer } from '../../shared/api.ts'
import { useSession } from '../lib/bootstrap.ts'
import { phoneNav, visibleNav, type NavEntry, type PhoneNav } from './nav.ts'

export interface Shell {
  business: BusinessSummary
  viewer: Viewer
  entries: NavEntry[]
  phone: PhoneNav
}

/** What the signed-in person can see, worked out once for the sidebar, the tab bar and the More page. */
export function useShell(): Shell {
  const { business, viewer } = useSession()
  return useMemo(() => {
    const entries = visibleNav({ role: viewer.role, modules: business.modules })
    return { business, viewer, entries, phone: phoneNav(entries) }
  }, [business, viewer])
}
