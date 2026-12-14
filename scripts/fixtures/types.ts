import type { ModuleId, PayPeriod, PersonState, Role } from '../../src/shared/domain.ts'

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
}
