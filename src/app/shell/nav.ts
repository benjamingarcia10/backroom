import type { ComponentType } from 'react'
import {
  ArrowLeftRight,
  BookOpen,
  CalendarDays,
  CalendarOff,
  Clock,
  Megaphone,
  NotebookPen,
  Settings,
  Sun,
  Tablet,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { roleAtLeast, type ModuleId, type Role } from '../../shared/domain.ts'
import { unreadAnnouncements } from '../lib/unread.ts'
import { tradeBadge } from '../pages/Trades/data.ts'

export interface NavEntry {
  id: string
  label: string
  icon: LucideIcon
  /** The page's URL. Anything below it, such as /handbook/opening, belongs to the same page. */
  path: string
  /** The lowest role that sees this entry. */
  minRole: Role
  /** The entry hides when the business has this module switched off. Omit for sections every business has. */
  module?: ModuleId
  /** Loads the page's code on first visit. The module's default export is the page component. */
  load: () => Promise<{ default: ComponentType }>
  /** A count shown beside the entry, such as unread posts. */
  badge?: NavBadge
}

/**
 * Where a navigation count comes from. It is a TanStack Query, fetched only
 * while the entry is visible and refreshed every minute and when the window
 * regains focus. A page that changes the count invalidates the same key, so
 * the badge updates at once. Keep the query small: every page loads it.
 */
export interface NavBadge {
  queryKey: readonly unknown[]
  queryFn: () => Promise<{ count: number }>
  /** What a screen reader hears after the label, such as "3 unread". */
  describe: (count: number) => string
}

/**
 * Every section of the app, in display order. Adding a section is one entry
 * here. The sidebar, the phone tab bar, the More page and the router all
 * read this list. On a phone the first four visible entries become tabs and
 * the rest move under More, so order the list by how often staff reach for
 * each section.
 */
export const NAV: readonly NavEntry[] = [
  { id: 'today', label: 'Today', icon: Sun, path: '/', minRole: 'staff', load: () => import('../pages/TodayPage.tsx') },
  {
    id: 'schedule',
    label: 'Schedule',
    icon: CalendarDays,
    path: '/schedule',
    minRole: 'staff',
    module: 'schedule',
    load: () => import('../pages/Schedule/SchedulePage.tsx'),
  },
  {
    id: 'time-off',
    label: 'Time off',
    icon: CalendarOff,
    path: '/time-off',
    minRole: 'staff',
    module: 'time_off',
    load: () => import('../pages/TimeOff/TimeOffPage.tsx'),
  },
  {
    id: 'trades',
    label: 'Trades',
    icon: ArrowLeftRight,
    path: '/trades',
    minRole: 'staff',
    module: 'trades',
    load: () => import('../pages/Trades/TradesPage.tsx'),
    badge: { ...tradeBadge, describe: (count) => (count === 1 ? '1 waiting' : `${count} waiting`) },
  },
  {
    id: 'hours',
    label: 'Hours',
    icon: Clock,
    path: '/hours',
    minRole: 'staff',
    module: 'hours',
    load: () => import('../pages/Hours/HoursPage.tsx'),
  },
  {
    id: 'log',
    label: 'Shift log',
    icon: NotebookPen,
    path: '/log',
    minRole: 'manager',
    module: 'shift_log',
    load: () => import('../pages/Log/LogPage.tsx'),
  },
  {
    id: 'announcements',
    label: 'Announcements',
    icon: Megaphone,
    path: '/announcements',
    minRole: 'staff',
    module: 'announcements',
    load: () => import('../pages/Announcements/AnnouncementsPage.tsx'),
    badge: { ...unreadAnnouncements, describe: (count) => `${count} unread` },
  },
  {
    id: 'handbook',
    label: 'Handbook',
    icon: BookOpen,
    path: '/handbook',
    minRole: 'staff',
    module: 'handbook',
    load: () => import('../pages/Handbook/HandbookPage.tsx'),
  },
  {
    id: 'people',
    label: 'People',
    icon: Users,
    path: '/people',
    minRole: 'manager',
    load: () => import('../pages/People/PeoplePage.tsx'),
  },
  {
    id: 'devices',
    label: 'Devices',
    icon: Tablet,
    path: '/devices',
    minRole: 'manager',
    module: 'shared_devices',
    load: () => import('../pages/Settings/Devices.tsx'),
  },
  {
    id: 'settings',
    label: 'Settings',
    icon: Settings,
    path: '/settings',
    minRole: 'owner',
    load: () => import('../pages/Settings/SettingsPage.tsx'),
  },
]

export const PHONE_TAB_COUNT = 4
export const MORE_PATH = '/more'

export interface NavAudience {
  role: Role
  modules: readonly ModuleId[]
}

export function visibleNav(audience: NavAudience, entries: readonly NavEntry[] = NAV): NavEntry[] {
  return entries.filter(
    (entry) =>
      roleAtLeast(audience.role, entry.minRole) &&
      (!entry.module || audience.modules.includes(entry.module)),
  )
}

export interface PhoneNav {
  tabs: NavEntry[]
  overflow: NavEntry[]
}

export function phoneNav(entries: readonly NavEntry[]): PhoneNav {
  // More only earns a tab when it would hold at least two sections.
  if (entries.length <= PHONE_TAB_COUNT + 1) return { tabs: [...entries], overflow: [] }
  return { tabs: entries.slice(0, PHONE_TAB_COUNT), overflow: entries.slice(PHONE_TAB_COUNT) }
}

export function isCurrent(entry: NavEntry, pathname: string): boolean {
  if (entry.path === '/') return pathname === '/'
  return pathname === entry.path || pathname.startsWith(`${entry.path}/`)
}
