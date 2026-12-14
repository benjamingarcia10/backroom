import { useId, useState } from 'react'
import { Link } from 'react-router'
import { ChevronRight, Clock, EyeOff } from 'lucide-react'
import type { DraftWeek, HoursReport, HoursShift, LocationSummary, PersonHours } from '../../../shared/api.ts'
import { decimalHours } from '../../../shared/schedule.ts'
import { addDays, formatDate, formatDateRange, formatDuration, type DateRange } from '../../../shared/time.ts'
import { cx } from '../../lib/cx.ts'
import { LAPTOP, useMediaQuery } from '../../lib/useMediaQuery.ts'
import { Button, Card, EmptyState } from '../../ui/index.ts'
import { formatHours } from '../Schedule/labels.ts'
import { plural, shiftTimes } from './labels.ts'
import styles from './Hours.module.css'

export interface TeamHoursProps {
  report: HoursReport
  locations: LocationSummary[]
  period: DateRange
}

/** Every person's hours in the period, a table on a laptop and a stack of cards on a phone. */
export function TeamHours({ report, locations, period }: TeamHoursProps) {
  const laptop = useMediaQuery(LAPTOP)
  const places = new Map(locations.map((place) => [place.id, place.name]))
  const placeOf = (shift: HoursShift) => (report.locationId === null && locations.length > 1 ? places.get(shift.locationId) : undefined)
  const shifts = report.people.reduce((sum, entry) => sum + entry.shifts.length, 0)

  return (
    <>
      <Summary minutes={report.minutes} people={report.people.length} shifts={shifts} />
      {report.draftWeeks.length > 0 && <DraftNote weeks={report.draftWeeks} places={places} />}
      {report.people.length === 0 ? (
        <Card>
          <EmptyState icon={<Clock />} title="No published hours in this period">
            Hours show up here once a week with shifts in {formatDateRange(period, 'short')} is published.
          </EmptyState>
        </Card>
      ) : laptop ? (
        <HoursTable report={report} shifts={shifts} placeOf={placeOf} />
      ) : (
        <HoursCards people={report.people} placeOf={placeOf} />
      )}
    </>
  )
}

function Summary({ minutes, people, shifts }: { minutes: number; people: number; shifts: number }) {
  return (
    <dl className={styles.summary}>
      <div className={styles.stat}>
        <dt>Total hours</dt>
        <dd className={styles.statValue} data-testid="hours-grand-total">
          {formatHours(minutes)}
        </dd>
        <dd className={styles.statDetail}>{decimalHours(minutes)} in decimal</dd>
      </div>
      <div className={styles.stat}>
        <dt>People</dt>
        <dd className={styles.statValue}>{people}</dd>
      </div>
      <div className={styles.stat}>
        <dt>Shifts</dt>
        <dd className={styles.statValue}>{shifts}</dd>
      </div>
    </dl>
  )
}

function DraftNote({ weeks, places }: { weeks: DraftWeek[]; places: Map<string, string> }) {
  const shifts = weeks.reduce((sum, week) => sum + week.shifts, 0)
  return (
    <div className={styles.draftNote} role="note" data-testid="hours-draft-note">
      <EyeOff className={styles.draftIcon} aria-hidden="true" />
      <div className={styles.draftText}>
        <p>
          <strong>
            {plural(shifts, 'shift', 'shifts')} in {plural(weeks.length, 'draft week', 'draft weeks')} not counted.
          </strong>{' '}
          Hours count once the week is published.
        </p>
        <ul className={styles.draftWeeks}>
          {weeks.map((week) => (
            <li key={`${week.locationId}_${week.weekStart}`}>
              <Link to={`/schedule?view=team&week=${week.weekStart}&location=${encodeURIComponent(week.locationId)}`}>
                {places.get(week.locationId) ?? 'A location'}, week of {formatDateRange({ start: week.weekStart, end: addDays(week.weekStart, 6) })}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

interface RowsProps {
  placeOf: (shift: HoursShift) => string | undefined
}

function HoursTable({ report, shifts, placeOf }: { report: HoursReport; shifts: number } & RowsProps) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  const caption = useId()
  const allOpen = report.people.every((entry) => open.has(entry.personId))
  const toggle = (personId: string) =>
    setOpen((current) => {
      const next = new Set(current)
      if (next.has(personId)) next.delete(personId)
      else next.add(personId)
      return next
    })

  return (
    <Card flush>
      <div className={styles.tableHeader}>
        <h3 id={caption} className={styles.tableTitle}>
          By person
        </h3>
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={allOpen}
          onClick={() => setOpen(allOpen ? new Set() : new Set(report.people.map((entry) => entry.personId)))}
        >
          {allOpen ? 'Hide all shifts' : 'Show all shifts'}
        </Button>
      </div>
      <table className={styles.table} aria-labelledby={caption}>
        <thead>
          <tr>
            <th scope="col">Person</th>
            <th scope="col" className={styles.number}>
              Shifts
            </th>
            <th scope="col" className={styles.number}>
              Hours
            </th>
            <th scope="col" className={styles.number}>
              Decimal
            </th>
          </tr>
        </thead>
        {report.people.map((entry) => {
          const expanded = open.has(entry.personId)
          return (
            <tbody key={entry.personId} className={styles.personGroup}>
              <tr className={styles.personRow}>
                <th scope="row">
                  <button
                    type="button"
                    className={styles.disclosure}
                    aria-expanded={expanded}
                    onClick={() => toggle(entry.personId)}
                  >
                    <ChevronRight className={cx(styles.chevron, expanded && styles.chevronOpen)} aria-hidden="true" />
                    <span className={styles.name}>{entry.displayName}</span>
                  </button>
                </th>
                <td className={styles.number}>{entry.shifts.length}</td>
                <td className={cx(styles.number, styles.strong)} data-testid={`hours-total-${entry.personId}`}>
                  {formatHours(entry.minutes)}
                </td>
                <td className={styles.number}>{decimalHours(entry.minutes)}</td>
              </tr>
              {expanded &&
                entry.shifts.map((shift) => (
                  <tr key={shift.id} className={styles.shiftRow} data-testid="hours-shift">
                    <td colSpan={2}>
                      <span className={styles.shiftDate}>{formatDate(shift.date, 'medium')}</span>
                      <span className={styles.shiftDetail}>{[shiftTimes(shift), placeOf(shift)].filter(Boolean).join(' · ')}</span>
                    </td>
                    <td className={styles.number}>{formatDuration(shift.minutes)}</td>
                    <td className={styles.number}>{decimalHours(shift.minutes)}</td>
                  </tr>
                ))}
            </tbody>
          )
        })}
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td className={styles.number}>{shifts}</td>
            <td className={cx(styles.number, styles.strong)}>{formatHours(report.minutes)}</td>
            <td className={styles.number}>{decimalHours(report.minutes)}</td>
          </tr>
        </tfoot>
      </table>
    </Card>
  )
}

function HoursCards({ people, placeOf }: { people: PersonHours[] } & RowsProps) {
  return (
    <section className={styles.cards} aria-label="Hours by person">
      {people.map((entry) => (
        <details key={entry.personId} className={styles.personCard}>
          <summary
            className={styles.cardSummary}
            aria-label={`${entry.displayName}, ${formatHours(entry.minutes)}, ${plural(entry.shifts.length, 'shift', 'shifts')}`}
          >
            <span className={styles.cardName}>
              <span className={styles.name}>{entry.displayName}</span>
              <span className={styles.cardCount}>{plural(entry.shifts.length, 'shift', 'shifts')}</span>
            </span>
            <span className={styles.cardTotal}>
              <span className={styles.strong} data-testid={`hours-total-${entry.personId}`}>
                {formatHours(entry.minutes)}
              </span>
              <span className={styles.cardDecimal}>{decimalHours(entry.minutes)}</span>
            </span>
          </summary>
          <ul className={styles.cardShifts}>
            {entry.shifts.map((shift) => (
              <li key={shift.id} className={styles.cardShift} data-testid="hours-shift">
                <span className={styles.cardShiftText}>
                  <span className={styles.shiftDate}>{formatDate(shift.date, 'medium')}</span>
                  <span className={styles.shiftDetail}>{[shiftTimes(shift), placeOf(shift)].filter(Boolean).join(' · ')}</span>
                </span>
                <span className={styles.number}>{formatDuration(shift.minutes)}</span>
              </li>
            ))}
          </ul>
        </details>
      ))}
    </section>
  )
}
