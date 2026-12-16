import { addDays, shiftInstants, todayIn, type IsoDate, type Minutes } from './time.ts'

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

/** Staff see their own hours. Managers and owners see everyone's. */
export function canSeeHoursOf(viewer: { role: Role; personId: string }, personId: string): boolean {
  return viewer.personId === personId || roleAtLeast(viewer.role, 'manager')
}

/** A week of one location's schedule. Staff see a week only once it is published. */
export const WEEK_STATES = ['draft', 'published'] as const
export type WeekState = (typeof WEEK_STATES)[number]

/**
 * A post shows until the end of its last day in the business time zone. The
 * routes apply the same rule in SQL as `expires_on IS NULL OR expires_on >= today`.
 */
export function announcementIsLive(expiresOn: string | null, today: string): boolean {
  return expiresOn === null || expiresOn >= today
}

/** How a person is available on one weekday. */
export const AVAILABILITY_KINDS = ['available', 'unavailable', 'window'] as const
export type AvailabilityKind = (typeof AVAILABILITY_KINDS)[number]

export const MAX_TIME_OFF_DAYS = 90

export const TIME_OFF_STATES = ['requested', 'approved', 'declined', 'cancelled'] as const
export type TimeOffState = (typeof TIME_OFF_STATES)[number]

/**
 * Who may approve or decline a time-off request. A manager decides for staff
 * and an owner for everyone, so nobody but an owner answers their own request.
 */
export function canDecideTimeOff(actor: { personId: string; role: Role }, request: { personId: string; role: Role }): boolean {
  if (actor.role === 'owner') return true
  return actor.personId !== request.personId && canManage(actor.role, request.role)
}

/**
 * Who may cancel a time-off request: whoever could decide it, at any time, and
 * the person who asked, except approved days that have all passed, because
 * cancelling those would rewrite the record of leave already taken.
 */
export function canCancelTimeOff(
  actor: { personId: string; role: Role },
  request: { personId: string; role: Role; state: TimeOffState; lastDay: IsoDate },
  today: IsoDate,
): boolean {
  if (canDecideTimeOff(actor, request)) return true
  return actor.personId === request.personId && !(request.state === 'approved' && request.lastDay < today)
}

/** A person sets their own availability, and a manager sets anyone's. */
export function canEditAvailability(actor: { personId: string; role: Role }, personId: string): boolean {
  return actor.personId === personId || roleAtLeast(actor.role, 'manager')
}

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

/** `changed`: the shift was edited after it was offered, so the trade ended. */
export const TRADE_STATES = ['offered', 'accepted', 'approved', 'declined', 'cancelled', 'expired', 'changed'] as const
export type TradeState = (typeof TRADE_STATES)[number]

/** What a person can do to a trade. Expiry is not here: the clock does it when the shift starts. */
export const TRADE_ACTIONS = ['accept', 'approve', 'decline', 'cancel'] as const
export type TradeAction = (typeof TRADE_ACTIONS)[number]

export interface TradeParties {
  state: TradeState
  fromPersonId: string
  fromRole: Role
  /** The coworker the shift was offered to, or null when it is offered to anyone. */
  toPersonId: string | null
  takerId: string | null
  takerRole: Role | null
}

/**
 * Who may approve or decline a trade. The same rule as time off, held for
 * both people in it: a manager decides between staff and an owner decides
 * any trade, so nobody but an owner answers a trade they are part of.
 */
export function canDecideTrade(actor: { personId: string; role: Role }, trade: TradeParties): boolean {
  const parties = [{ personId: trade.fromPersonId, role: trade.fromRole }]
  if (trade.takerId && trade.takerRole) parties.push({ personId: trade.takerId, role: trade.takerRole })
  return parties.every((party) => canDecideTimeOff(actor, party))
}

/**
 * Whether a person may take a step on a trade. Whether the step fits the
 * trade's state is the state machine's call in `src/worker/schedule/trade.ts`.
 * Anyone but the person offering may take an offer made to anyone, and only
 * the named coworker may take or turn down one made to them. The person
 * offering, and whoever could decide, may cancel.
 */
export function mayActOnTrade(actor: { personId: string; role: Role }, trade: TradeParties, action: TradeAction): boolean {
  switch (action) {
    case 'accept':
      return actor.personId !== trade.fromPersonId && (trade.toPersonId === null || trade.toPersonId === actor.personId)
    case 'approve':
      return canDecideTrade(actor, trade)
    case 'decline':
      return trade.state === 'offered' ? trade.toPersonId === actor.personId : canDecideTrade(actor, trade)
    case 'cancel':
      return actor.personId === trade.fromPersonId || canDecideTrade(actor, trade)
  }
}

/**
 * The day Today shows a person: yesterday while their shift dated yesterday
 * is still open by `shiftDayOpen`, so a closing shift past midnight can finish
 * its work, and today otherwise. Managers always see today.
 */
export function workingDate(role: Role, shiftsDayBefore: readonly ShiftClock[], now: Date, timeZone: string): IsoDate {
  const today = todayIn(timeZone, now)
  const stillOnYesterday = !roleAtLeast(role, 'manager') && shiftsDayBefore.some((shift) => shiftDayOpen(shift, now, timeZone))
  return stillOnYesterday ? addDays(today, -1) : today
}

/** A person writes their own shift log. A manager or an owner may correct anyone's. */
export function canEditLogOf(actor: { personId: string; role: Role }, personId: string): boolean {
  return actor.personId === personId || roleAtLeast(actor.role, 'manager')
}

/** Wrong PINs in a row before a person's PIN stops working on every shared device for a while. */
export const PIN_MAX_FAILURES = 5
/**
 * Wrong PINs on one shared device, whoever they were for, within
 * DEVICE_PIN_WINDOW_MINUTES of the first, before it stops taking PINs for a
 * while. A right PIN does not clear them.
 */
export const DEVICE_PIN_MAX_FAILURES = 10
export const DEVICE_PIN_WINDOW_MINUTES = 15
export const PIN_LOCK_MINUTES = 15
/** Times a person may set their PIN in any hour. */
export const PIN_SETS_PER_HOUR = 5
/** A PIN entry on a shared device lasts this long after the last thing done with it. */
export const PIN_IDLE_SECONDS = 60
/** A turn on a shared device ends this long after the PIN was entered, however busy the person keeps it. */
export const TURN_MAX_MINUTES = 20
/**
 * The person a shared device's page believes is acting when it sends a
 * request. The Worker refuses the request when someone else is acting by the
 * time it arrives, so a change made under one name never lands under another.
 */
export const ACTING_HEADER = 'x-backroom-acting'

/** A PIN of one repeated digit, or digits that step up or down by one, such as 1234 or 9876. */
export function isGuessablePin(pin: string): boolean {
  const digits = [...pin].map(Number)
  const steps = digits.slice(1).map((digit, index) => digit - (digits[index] as number))
  return steps.every((step) => step === 0) || steps.every((step) => step === 1) || steps.every((step) => step === -1)
}
