import { shiftInstants, todayIn, type IsoDate, type Minutes } from './time.ts'

export { MODULES, isModuleId, type ModuleId } from './modules.ts'

export const ROLES = ['staff', 'manager', 'owner'] as const
export type Role = (typeof ROLES)[number]

export const ROLE_LABELS: Record<Role, string> = { staff: 'Staff', manager: 'Manager', owner: 'Owner' }

export function roleAtLeast(role: Role, required: Role): boolean {
  return ROLES.indexOf(role) >= ROLES.indexOf(required)
}

export const PERSON_STATES = ['invited', 'active', 'removed'] as const
export type PersonState = (typeof PERSON_STATES)[number]

export const PAY_PERIODS = ['weekly', 'biweekly', 'semimonthly', 'monthly'] as const
export type PayPeriod = (typeof PAY_PERIODS)[number]

/**
 * Who may manage whom. An owner manages everyone. A manager manages staff
 * only, so a manager can never hand out or take away a manager or owner role.
 */
export function assignableRoles(actor: Role): Role[] {
  if (actor === 'owner') return [...ROLES]
  if (actor === 'manager') return ['staff']
  return []
}

export function canManage(actor: Role, target: Role): boolean {
  return assignableRoles(actor).includes(target)
}

/** A week of one location's schedule. Staff see a week only once it is published. */
export const WEEK_STATES = ['draft', 'published'] as const
export type WeekState = (typeof WEEK_STATES)[number]

/** How long after a shift ends its person may still finish that day's checklists and tasks. */
export const WORK_GRACE_MINUTES = 120

interface ShiftClock {
  date: IsoDate
  starts: Minutes
  ends: Minutes
}

/**
 * Whether a shift still lets its person work the day it is dated: all of that
 * day, and after it until the grace past the shift's end, so a closing shift
 * that runs past midnight can finish the day's closing checklist.
 */
export function shiftDayOpen(shift: ShiftClock, now: Date, timeZone: string): boolean {
  const today = todayIn(timeZone, now)
  if (shift.date === today) return true
  if (shift.date > today) return false
  const { end } = shiftInstants(shift.date, shift.starts, shift.ends, timeZone)
  return now.getTime() <= end.getTime() + WORK_GRACE_MINUTES * 60_000
}

/**
 * Who may tick a checklist item or complete a task at a location on a date.
 * A manager or an owner always may, on any day. Anyone else needs a published
 * shift there dated that day that is still open by `shiftDayOpen`. Everyone
 * else sees the day read-only. `shiftsThere` are the actor's published shifts
 * at the location.
 */
export function mayWorkOn(
  actor: { role: Role; shiftsThere: readonly ShiftClock[] },
  date: IsoDate,
  now: Date,
  timeZone: string,
): boolean {
  if (roleAtLeast(actor.role, 'manager')) return true
  return actor.shiftsThere.some((shift) => shift.date === date && shiftDayOpen(shift, now, timeZone))
}
