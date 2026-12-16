import type { UnreadAnnouncementsResponse } from '../../shared/api.ts'
import { api } from './api.ts'

/**
 * The signed-in person's unread announcements, which the Today card lists.
 * The navigation badge comes from the pulse instead; the key sits in the
 * `['announcements']` area, so invalidating it asks the pulse again too.
 */
export const unreadAnnouncements = {
  queryKey: ['announcements', 'unread'],
  queryFn: () => api<UnreadAnnouncementsResponse>('/announcements/unread'),
} as const
