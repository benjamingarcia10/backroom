import { MODULES } from '../../src/shared/domain.ts'
import type { Fixture } from './types.ts'

const hour = (h: number, m = 0) => h * 60 + m

const weekdays = (days: number[], opens: number, closes: number) => days.map((weekday) => ({ weekday, opens, closes }))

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
}
