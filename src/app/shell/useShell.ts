import { useMemo } from 'react'
import type { BusinessSummary, Viewer } from '../../shared/api.ts'
import type { Role } from '../../shared/domain.ts'
import { useBootstrap } from '../lib/bootstrap.ts'
import { phoneNav, visibleNav, type NavEntry, type PhoneNav } from './nav.ts'

export interface Shell {
  loading: boolean
  business: BusinessSummary | null
  viewer: Viewer | null
  role: Role
  entries: NavEntry[]
  phone: PhoneNav
}

/** What the signed-in person can see, worked out once for the sidebar, the tab bar and the More page. */
export function useShell(): Shell {
  const { data, isPending } = useBootstrap()
  const business = data?.business ?? null
  const viewer = data?.viewer ?? null
  // With nobody signed in there is no role to filter by, so the shell shows every section.
  const role: Role = viewer?.role ?? 'owner'
  const modules = business?.modules ?? null

  return useMemo(() => {
    const entries = visibleNav({ role, modules })
    return { loading: isPending, business, viewer, role, entries, phone: phoneNav(entries) }
  }, [isPending, business, viewer, role, modules])
}
