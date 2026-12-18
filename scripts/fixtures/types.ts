import type { ModuleId, PayPeriod, PersonState, Role, WeekState } from '../../src/shared/domain.ts'
import type { LogFieldKind, LogValue } from '../../src/shared/log.ts'

/**
 * A fixture is a whole invented business. Every person, address and record
 * in one is made up. Emails end in example.com, which can never be a real
 * inbox. A later feature adds its own optional section here and its own
 * insert step in seed.ts.
 */
export interface Fixture {
  business: {
    name: string
    timeZone: string
    /** 0 is Sunday. */
    weekStart: number
    payPeriod: PayPeriod
    payPeriodAnchor: string
    modules: ModuleId[]
  }
  locations: Array<{
    id: string
    name: string
    address: string
    /** One entry per open weekday, in minutes from midnight. A missing weekday is closed. */
    hours: Array<{ weekday: number; opens: number; closes: number }>
  }>
  people: Array<{
    id: string
    email: string
    displayName: string
    role: Role
    state: PersonState
  }>
  /** Named shifts offered when a manager adds a shift. Times are minutes from midnight. Left out, `weekdays` is every day. */
  shiftTemplates?: Array<{ id: string; name: string; starts: number; ends: number; weekdays?: number[] }>
  /**
   * Weeks of shifts, placed relative to the day the fixture is seeded, so the
   * demo always has a current week. `week` 0 is the week that holds today and
   * 1 is the week after. `day` counts from the first day of that week.
   */
  schedule?: Array<{
    locationId: string
    week: number
    state: WeekState
    shifts: Array<{ personId: string; day: number; starts: number; ends: number; note?: string }>
  }>
  /** Posts from a manager, with who has already read each one. */
  announcements?: Array<{
    id: string
    title: string
    /** Markdown. */
    body: string
    pinned: boolean
    authorId: string
    /** An instant, as an ISO string. */
    postedAt: string
    readBy: string[]
  }>
  /** Handbook pages in contents order. */
  handbook?: Array<{ id: string; title: string; body: string }>
  /** Checklists each location runs, with their steps in order. Weekdays count from 0 for Sunday. */
  checklists?: Array<{ id: string; locationId: string; name: string; weekdays: number[]; items: string[] }>
  /** Tasks made again every week on the chosen weekdays. */
  recurringTasks?: Array<{ id: string; locationId: string; title: string; weekdays: number[] }>
  /**
   * One-off tasks, placed relative to the day the fixture is seeded: `offset`
   * 0 is today. With `personId`, the task goes on that person's shift that
   * day at that location, when the schedule gives them one.
   */
  tasks?: Array<{ id: string; locationId: string; title: string; offset: number; personId?: string }>
  /** The business's own shift log fields, in order. */
  logFields?: Array<{ id: string; label: string; kind: LogFieldKind; required?: boolean; min?: number; max?: number }>
  /** Shift log values, placed relative to the day the fixture is seeded: `offset` -1 is yesterday. */
  logEntries?: Array<{ id: string; fieldId: string; personId: string; locationId: string; offset: number; value: LogValue }>
}
