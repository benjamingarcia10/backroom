/**
 * What stands in the way of a shift: another shift of the same person,
 * approved time off, or the person's weekly availability. A conflict is a
 * warning. A manager may save over it, so nothing here refuses anything.
 *
 * `findConflicts` is pure. The Worker runs it before a save and for every
 * shift of a week it answers, and a page can run it on what it already holds.
 */
import { overlapWindow, shiftsOverlap, type ShiftTimes } from './schedule.ts'
import {
  addDays,
  daysBetween,
  formatDate,
  formatDateRange,
  formatTimeRange,
  spanMinutes,
  weekdayName,
  weekdayOf,
  MINUTES_PER_DAY,
  type IsoDate,
  type Minutes,
} from './time.ts'

export interface ConflictShift extends ShiftTimes {
  id: string
  personId: string
}

/** One weekday of one person, as stored. A weekday with no rule is available all day. */
export interface AvailabilityRule {
  personId: string
  weekday: number
  kind: 'unavailable' | 'window'
  /** Both set for a window and both null otherwise. An end at or below the start runs past midnight. */
  starts: Minutes | null
  ends: Minutes | null
}

/** Approved time off only. A request that is pending, declined or cancelled blocks nothing. */
export interface ApprovedTimeOff {
  id: string
  personId: string
  firstDay: IsoDate
  lastDay: IsoDate
}

export type Conflict =
  | { kind: 'double_booking'; shiftId: string; personId: string; other: ConflictShift }
  | { kind: 'time_off'; shiftId: string; personId: string; timeOffId: string; firstDay: IsoDate; lastDay: IsoDate }
  | { kind: 'availability'; shiftId: string; personId: string; rule: AvailabilityRule }

export type ConflictKind = Conflict['kind']

export interface ConflictContext {
  /** Every shift the subjects could overlap, at any location. It may include the subjects themselves. */
  shifts: readonly ConflictShift[]
  rules: readonly AvailabilityRule[]
  timeOff: readonly ApprovedTimeOff[]
}

function byPerson<Row extends { personId: string }>(rows: readonly Row[]): Map<string, Row[]> {
  const groups = new Map<string, Row[]>()
  for (const row of rows) {
    const group = groups.get(row.personId)
    if (group) group.push(row)
    else groups.set(row.personId, [row])
  }
  return groups
}

/** True when the shift shares any time with the days off. A shift that runs past midnight into the first day off does. */
export function shiftMeetsTimeOff(shift: ShiftTimes, off: Pick<ApprovedTimeOff, 'firstDay' | 'lastDay'>): boolean {
  const offStarts = daysBetween(shift.date, off.firstDay) * MINUTES_PER_DAY
  const offEnds = (daysBetween(shift.date, off.lastDay) + 1) * MINUTES_PER_DAY
  return shift.starts < offEnds && offStarts < shift.starts + spanMinutes(shift.starts, shift.ends)
}

/**
 * The rule a shift breaks, or null when the person is available for all of
 * it. The day before, the day itself and the day after each give the hours
 * the person can work, and the shift must sit inside them. So a shift that
 * runs past midnight is held to the next day's rule for its last hours.
 */
function brokenRule(shift: ShiftTimes, rules: readonly AvailabilityRule[]): AvailabilityRule | null {
  if (rules.length === 0) return null
  const ruleOn = (offset: number) => rules.find((rule) => rule.weekday === weekdayOf(addDays(shift.date, offset)))
  let covered = shift.starts
  for (const offset of [-1, 0, 1]) {
    const rule = ruleOn(offset)
    if (rule?.kind === 'unavailable') continue
    const midnight = offset * MINUTES_PER_DAY
    const from = midnight + (rule?.starts ?? 0)
    const until = rule ? from + spanMinutes(rule.starts ?? 0, rule.ends ?? 0) : midnight + MINUTES_PER_DAY
    if (from <= covered && until > covered) covered = until
  }
  if (covered >= shift.starts + spanMinutes(shift.starts, shift.ends)) return null
  return ruleOn(Math.floor(covered / MINUTES_PER_DAY)) ?? null
}

/** Every conflict of each subject shift, in the order the subjects came: double bookings, then time off, then availability. */
export function findConflicts(subjects: readonly ConflictShift[], context: ConflictContext): Conflict[] {
  const shifts = byPerson(context.shifts)
  const rules = byPerson(context.rules)
  const timeOff = byPerson(context.timeOff)
  const found: Conflict[] = []
  for (const subject of subjects) {
    const { id: shiftId, personId } = subject
    // A shift is shorter than a day, so only shifts dated the day before, of or after can overlap it. ISO dates compare as text.
    const window = overlapWindow(subject.date)
    for (const other of shifts.get(personId) ?? []) {
      if (other.date < window.from || other.date > window.to) continue
      if (other.id !== shiftId && shiftsOverlap(subject, other)) found.push({ kind: 'double_booking', shiftId, personId, other })
    }
    for (const off of timeOff.get(personId) ?? []) {
      if (shiftMeetsTimeOff(subject, off)) {
        found.push({ kind: 'time_off', shiftId, personId, timeOffId: off.id, firstDay: off.firstDay, lastDay: off.lastDay })
      }
    }
    const rule = brokenRule(subject, rules.get(personId) ?? [])
    if (rule) found.push({ kind: 'availability', shiftId, personId, rule })
  }
  return found
}

/** One sentence that names the person and the reason, for a warning and for a screen reader. */
export function conflictReason(conflict: Conflict, personName: string, locale?: string): string {
  switch (conflict.kind) {
    case 'double_booking': {
      const { other } = conflict
      return `${personName} already works ${formatTimeRange(other.starts, other.ends, locale)} on ${formatDate(other.date, 'full', locale)}.`
    }
    case 'time_off':
      return conflict.firstDay === conflict.lastDay
        ? `${personName} has approved time off on ${formatDate(conflict.firstDay, 'full', locale)}.`
        : `${personName} has approved time off, ${formatDateRange({ start: conflict.firstDay, end: conflict.lastDay }, 'short', locale)}.`
    case 'availability': {
      const { rule } = conflict
      const day = `${weekdayName(rule.weekday, 'long', locale)}s`
      return rule.kind === 'unavailable'
        ? `${personName} is not available on ${day}.`
        : `${personName} is only available ${formatTimeRange(rule.starts ?? 0, rule.ends ?? 0, locale)} on ${day}.`
    }
  }
}

export const CONFLICT_LABELS: Record<ConflictKind, string> = {
  double_booking: 'Double booked',
  time_off: 'Time off',
  availability: 'Availability',
}
