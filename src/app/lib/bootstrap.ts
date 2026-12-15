import { useQuery } from '@tanstack/react-query'
import type { BootstrapResponse, BusinessSummary, DeviceSummary, Viewer } from '../../shared/api.ts'
import { DATABASE_CLAIMED } from '../../shared/fingerprint.ts'
import { NOT_CONFIGURED } from '../../shared/keys.ts'
import { api, ApiRequestError } from './api.ts'

export const bootstrapQuery = {
  queryKey: ['bootstrap'],
  queryFn: () => api<BootstrapResponse>('/bootstrap'),
  staleTime: 60_000,
  // Asking again cannot change whose database it is.
  retry: (failures: number, error: Error) => !(error instanceof ApiRequestError && (error.code === DATABASE_CLAIMED || error.code === NOT_CONFIGURED)) && failures < 1,
} as const

export function useBootstrap() {
  return useQuery(bootstrapQuery)
}

/**
 * The business and the signed-in person, for a page inside the shell. The
 * router only shows such a page once both exist, so neither is ever null here.
 *
 * On a shared store device nobody is signed in. Pages then see the device as
 * a staff viewer with no person id, so they show what staff see; the Worker
 * holds the device to its own, narrower limits whatever the page asks for.
 */
export function useSession(): { business: BusinessSummary; viewer: Viewer; device: DeviceSummary | null } {
  const { data } = useBootstrap()
  if (!data?.business) throw new Error('useSession needs a signed-in person and a business')
  if (data.viewer) return { business: data.business, viewer: data.viewer, device: null }
  if (!data.device) throw new Error('useSession needs a signed-in person or a shared device')
  return { business: data.business, viewer: deviceViewer(data.device), device: data.device }
}

function deviceViewer(device: DeviceSummary): Viewer {
  return { personId: '', email: '', displayName: device.name, role: 'staff' }
}

export async function signOut(): Promise<void> {
  await api('/auth/sign-out', { method: 'POST' })
  // A full load drops every cached answer that belonged to the person who left.
  window.location.assign('/sign-in')
}
