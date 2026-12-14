import { useQuery } from '@tanstack/react-query'
import type { BootstrapResponse } from '../../shared/api.ts'
import { api } from './api.ts'

export const bootstrapQuery = {
  queryKey: ['bootstrap'],
  queryFn: () => api<BootstrapResponse>('/bootstrap'),
  staleTime: 60_000,
} as const

export function useBootstrap() {
  return useQuery(bootstrapQuery)
}
