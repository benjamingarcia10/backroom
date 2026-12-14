import { MODULES } from '../../src/shared/domain.ts'
import type { Fixture } from './types.ts'

const hour = (h: number, m = 0) => h * 60 + m

const weekdays = (days: number[], opens: number, closes: number) => days.map((weekday) => ({ weekday, opens, closes }))

const OWNER = 'per-demo-owner'
const MANAGER = 'per-demo-manager'
const TEO = 'per-demo-staff-1'
const PRIYA = 'per-demo-staff-2'
const JONAH = 'per-demo-staff-3'
const MEI = 'per-demo-staff-4'

const MORNING = [hour(9), hour(13, 30)] as const
const AFTERNOON = [hour(13, 30), hour(18)] as const
const FULL_DAY = [hour(9), hour(17)] as const
const SATURDAY = [hour(10), hour(16)] as const

/** The same shift on several days of a week. Day 0 is the first day of the week, a Monday here. */
const on = (personId: string, days: number[], [starts, ends]: readonly [number, number], note?: string) =>
  days.map((day) => ({ personId, day, starts, ends, ...(note ? { note } : {}) }))

/** Maple & Finch, an invented shop with two locations and six invented people. */
export const demo: Fixture = {
  business: {
    name: 'Maple & Finch',
    timeZone: 'America/Chicago',
    weekStart: 1,
    payPeriod: 'biweekly',
    payPeriodAnchor: '2026-01-05',
    modules: [...MODULES],
  },
  locations: [
    {
      id: 'loc-demo-main-street',
      name: 'Main Street',
      address: '100 Example Street',
      hours: [...weekdays([1, 2, 3, 4, 5], hour(9), hour(18)), ...weekdays([6], hour(10), hour(16))],
    },
    {
      id: 'loc-demo-riverside',
      name: 'Riverside',
      address: '200 Sample Avenue',
      hours: [...weekdays([2, 3, 4, 5, 6], hour(11), hour(20)), ...weekdays([0], hour(11), hour(17))],
    },
  ],
  people: [
    { id: 'per-demo-owner', email: 'owner@example.com', displayName: 'Rowan Vale', role: 'owner', state: 'active' },
    { id: 'per-demo-manager', email: 'manager@example.com', displayName: 'Imani Brook', role: 'manager', state: 'active' },
    { id: 'per-demo-staff-1', email: 'staff1@example.com', displayName: 'Teo Marsh', role: 'staff', state: 'active' },
    { id: 'per-demo-staff-2', email: 'staff2@example.com', displayName: 'Priya Lark', role: 'staff', state: 'active' },
    { id: 'per-demo-staff-3', email: 'staff3@example.com', displayName: 'Jonah Reed', role: 'staff', state: 'active' },
    { id: 'per-demo-staff-4', email: 'staff4@example.com', displayName: 'Mei Hollis', role: 'staff', state: 'invited' },
  ],
  shiftTemplates: [
    { id: 'tpl-demo-morning', name: 'Morning', starts: MORNING[0], ends: MORNING[1] },
    { id: 'tpl-demo-afternoon', name: 'Afternoon', starts: AFTERNOON[0], ends: AFTERNOON[1] },
    { id: 'tpl-demo-full-day', name: 'Full day', starts: FULL_DAY[0], ends: FULL_DAY[1] },
  ],
  schedule: [
    {
      locationId: 'loc-demo-main-street',
      week: 0,
      state: 'published',
      shifts: [
        ...on(OWNER, [0, 2, 4], FULL_DAY),
        ...on(MANAGER, [1, 3], FULL_DAY),
        ...on(MANAGER, [5], SATURDAY),
        ...on(TEO, [0, 1, 3], MORNING),
        ...on(TEO, [5], SATURDAY, 'Stock delivery at 11'),
        ...on(PRIYA, [0, 2, 4], AFTERNOON),
        ...on(JONAH, [1, 3], AFTERNOON),
        ...on(JONAH, [4], MORNING),
      ],
    },
    {
      locationId: 'loc-demo-riverside',
      week: 0,
      state: 'published',
      shifts: [...on(JONAH, [2], [hour(11), hour(17)]), ...on(PRIYA, [5], [hour(11), hour(20)]), ...on(MEI, [6], [hour(11), hour(17)])],
    },
    {
      locationId: 'loc-demo-main-street',
      week: 1,
      state: 'draft',
      shifts: [
        ...on(OWNER, [0, 2], FULL_DAY),
        ...on(MANAGER, [1, 3, 4], FULL_DAY),
        ...on(TEO, [0, 1], MORNING),
        ...on(PRIYA, [0, 2], AFTERNOON),
        ...on(JONAH, [3], AFTERNOON),
      ],
    },
  ],
}
