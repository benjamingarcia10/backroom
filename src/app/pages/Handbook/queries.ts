import type { QueryClient } from '@tanstack/react-query'
import type { HandbookContentsResponse, HandbookPageResponse } from '../../../shared/api.ts'
import { api } from '../../lib/api.ts'

export const contentsQuery = (search: string) => ({
  queryKey: ['handbook', 'contents', search] as const,
  queryFn: () => api<HandbookContentsResponse>(`/handbook${search ? `?q=${encodeURIComponent(search)}` : ''}`),
})

export const pageQuery = (id: string) => ({
  queryKey: ['handbook', 'page', id] as const,
  queryFn: () => api<HandbookPageResponse>(`/handbook/${encodeURIComponent(id)}`),
})

export function refreshHandbook(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: ['handbook'] })
}
