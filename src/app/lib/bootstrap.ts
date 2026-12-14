import { useQuery } from '@tanstack/react-query'
import type { BootstrapResponse, BusinessSummary, Viewer } from '../../shared/api.ts'
import { api } from './api.ts'

export const bootstrapQuery = {
  queryKey: ['bootstrap'],
  queryFn: () => api<BootstrapResponse>('/bootstrap'),
  staleTime: 60_000,
} as const

export function useBootstrap() {
  return useQuery(bootstrapQuery)
}

/**
 * The business and the signed-in person, for a page inside the shell. The
 * router only shows such a page once both exist, so neither is ever null here.
 */
export function useSession(): { business: BusinessSummary; viewer: Viewer } {
  const { data } = useBootstrap()
  if (!data?.business || !data.viewer) throw new Error('useSession needs a signed-in person and a business')
  return { business: data.business, viewer: data.viewer }
}

export async function signOut(): Promise<void> {
  await api('/auth/sign-out', { method: 'POST' })
  // A full load drops every cached answer that belonged to the person who left.
  window.location.assign('/sign-in')
}
