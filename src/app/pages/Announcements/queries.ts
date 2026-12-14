import type { QueryClient } from '@tanstack/react-query'

export const feedKey = ['announcements', 'feed'] as const

/** Refreshes everything that shows announcements: the feed, the readers lists, the badge and the Today card. */
export function refreshAnnouncements(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: ['announcements'] })
}
