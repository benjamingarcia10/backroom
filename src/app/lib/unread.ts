import type { UnreadAnnouncementsResponse } from '../../shared/api.ts'
import { api } from './api.ts'

/**
 * The signed-in person's unread announcements. The navigation badge and the
 * Today page read this one query, so acknowledging a post updates both once
 * the page invalidates `unreadAnnouncements.queryKey`.
 */
export const unreadAnnouncements = {
  queryKey: ['announcements', 'unread'],
  queryFn: () => api<UnreadAnnouncementsResponse>('/announcements/unread'),
} as const
