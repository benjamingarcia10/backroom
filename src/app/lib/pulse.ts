import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query'
import type { PulseCount, PulseResponse } from '../../shared/api.ts'
import { api } from './api.ts'
import { bootstrapQuery } from './bootstrap.ts'

export const PULSE_MS = 30_000

/** One small read every open page makes: the navigation counts, and whether bootstrap changed. */
export const pulseQuery = {
  queryKey: ['pulse'],
  queryFn: () => api<PulseResponse>('/pulse'),
} as const

/** A navigation count and the query key its page keeps its data under. */
export interface PulseArea {
  count: PulseCount
  area: QueryKey
}

const within = (key: QueryKey, area: QueryKey) => area.every((part, index) => key[index] === part)

function askNow(client: QueryClient) {
  // An answer already on its way will do.
  return client.refetchQueries({ queryKey: pulseQuery.queryKey }, { cancelRefetch: false })
}

/**
 * Polls the pulse every 30 seconds while the page is visible, and once when it
 * becomes visible or the window regains focus. Call it once, in the shell.
 *
 * When the pulse says bootstrap changed, bootstrap is read again, so the
 * navigation and the router follow. When a count changes, the queries of that
 * count's page are refreshed, so an open page shows someone else's change. When
 * a page refreshes its own queries after a change, the pulse is asked again, so
 * the count follows at once.
 */
export function usePulse(areas: readonly PulseArea[]): PulseResponse | undefined {
  const client = useQueryClient()
  const { data } = useQuery({ ...pulseQuery, refetchInterval: PULSE_MS, refetchOnWindowFocus: false })
  const previous = useRef<PulseResponse | undefined>(undefined)
  const following = useRef(false)

  useEffect(() => {
    const wake = () => {
      if (document.visibilityState === 'visible') void askNow(client)
    }
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('focus', wake)
    return () => {
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('focus', wake)
    }
  }, [client])

  useEffect(
    () =>
      client.getQueryCache().subscribe((event) => {
        if (following.current || event.type !== 'updated' || event.action.type !== 'invalidate') return
        if (areas.some(({ area }) => within(event.query.queryKey, area))) void askNow(client)
      }),
    [client, areas],
  )

  useEffect(() => {
    if (!data) return
    const booted = client.getQueryData(bootstrapQuery.queryKey) as { version?: string } | undefined
    if (booted && booted.version !== data.version) void client.invalidateQueries({ queryKey: bootstrapQuery.queryKey })
    const before = previous.current
    previous.current = data
    if (!before) return
    const stale = areas.filter(({ count }) => before.counts[count] !== data.counts[count]).map(({ area }) => area)
    if (before.reads !== data.reads) stale.push(['announcements'])
    following.current = true
    try {
      for (const area of stale) void client.invalidateQueries({ queryKey: area })
    } finally {
      following.current = false
    }
  }, [client, data, areas])

  return data
}

/** The pulse as the shell last read it, for a page that shows counts. It never asks the Worker itself. */
export function useLastPulse(): PulseResponse | undefined {
  return useQuery({ ...pulseQuery, enabled: false }).data
}
