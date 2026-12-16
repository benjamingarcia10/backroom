import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { MyShift } from '../../../shared/api.ts'
import { shiftMinutes } from '../../../shared/schedule.ts'
import {
  addDays,
  addMonths,
  daysBetween,
  formatDate,
  formatDuration,
  formatMonth,
  formatTimeRange,
  formatTimeRangeShort,
  monthStartOf,
  monthWeeks,
  weekdayName,
  weekdaysFrom,
  weekStartOf,
  type IsoDate,
} from '../../../shared/time.ts'
import { cx } from '../../lib/cx.ts'
import { Button, Card, EmptyState, IconButton, List, ListRow } from '../../ui/index.ts'
import { useMyShiftsBetween } from './data.ts'
import { shiftLabel } from './labels.ts'
import type { MyShiftsProps } from './MyShifts.tsx'
import styles from './MyCalendar.module.css'

/** The same day of the month `months` away, or that month's last day when it is shorter. */
function sameDayIn(date: IsoDate, months: number): IsoDate {
  const start = addMonths(date, months)
  const length = daysBetween(start, addMonths(start, 1))
  return addDays(start, Math.min(daysBetween(monthStartOf(date), date), length - 1))
}

/** Where each key moves focus in the grid, as the date grid pattern has it. */
function keyTarget(key: string, date: IsoDate, weekStart: number): IsoDate | null {
  switch (key) {
    case 'ArrowLeft':
      return addDays(date, -1)
    case 'ArrowRight':
      return addDays(date, 1)
    case 'ArrowUp':
      return addDays(date, -7)
    case 'ArrowDown':
      return addDays(date, 7)
    case 'Home':
      return weekStartOf(date, weekStart)
    case 'End':
      return addDays(weekStartOf(date, weekStart), 6)
    case 'PageUp':
      return sameDayIn(date, -1)
    case 'PageDown':
      return sameDayIn(date, 1)
    default:
      return null
  }
}

/**
 * The person's published shifts as a month grid. Each day shows its time
 * ranges where they fit and a mark where they do not; choosing a day lists its
 * shifts in full below the grid. Weeks start on the business's week start.
 *
 * It is a table, as the team's week grid is, so a screen reader moves by row
 * and column with the weekday headers. One day takes Tab and the arrow keys,
 * Home, End, Page Up and Page Down move between days and months.
 */
export function MyCalendar({ today, weekStart, timeZone, viewerName, locations }: MyShiftsProps) {
  const thisMonth = monthStartOf(today)
  const [month, setMonth] = useState(thisMonth)
  const [focused, setFocused] = useState(today)
  const [chosen, setChosen] = useState<IsoDate | null>(null)
  const grid = useRef<HTMLTableElement>(null)
  const moved = useRef(false)
  const titleId = useId()

  const weeks = monthWeeks(month, weekStart)
  const days = weeks.flat()
  const first = days[0] ?? month
  const last = days.at(-1) ?? month
  const { data, isError, isFetching, isPlaceholderData, refetch } = useMyShiftsBetween(first, last)
  // Until this month's answer arrives, `data` is the last month's, kept so the grid does not blank.
  const loading = !isError && (!data || isPlaceholderData)
  const byDay = new Map<IsoDate, MyShift[]>()
  for (const shift of data?.shifts ?? []) byDay.set(shift.date, [...(byDay.get(shift.date) ?? []), shift])
  const places = new Map(locations.map((location) => [location.id, location.name]))
  const showPlace = locations.length > 1
  const inMonth = (date: IsoDate) => monthStartOf(date) === month
  const shiftsInMonth = days.filter(inMonth).reduce((total, date) => total + (byDay.get(date)?.length ?? 0), 0)

  // One day in the grid takes Tab; arrow keys move between days.
  const tabStop = days.includes(focused) ? focused : month === thisMonth ? today : month

  useEffect(() => {
    if (!moved.current) return
    moved.current = false
    grid.current?.querySelector<HTMLElement>(`[data-date="${tabStop}"]`)?.focus()
  }, [tabStop])

  const showMonth = (next: IsoDate, focus: IsoDate) => {
    setMonth(next)
    setFocused(focus)
    setChosen(null)
  }

  const onKey = (event: KeyboardEvent, date: IsoDate) => {
    const target = keyTarget(event.key, date, weekStart)
    if (!target) return
    event.preventDefault()
    if (target === date) return
    moved.current = true
    setFocused(target)
    if (!inMonth(target)) {
      setMonth(monthStartOf(target))
      setChosen(null)
    }
  }

  const label = (date: IsoDate, shifts: MyShift[]) => {
    const day = `${formatDate(date, 'full')}${date === today ? ', today' : ''}`
    return shifts.length === 0 ? `${day}, no shift` : `${day}: ${shifts.map((shift) => shiftLabel(shift, viewerName, timeZone)).join('; ')}`
  }

  const chosenShifts = chosen ? (byDay.get(chosen) ?? []) : []

  return (
    <Card
      flush
      className={styles.calendar}
      title={<span id={titleId}>{formatMonth(month)}</span>}
      description={loading ? 'Loading shifts…' : !isError && shiftsInMonth === 0 ? 'No shifts this month.' : undefined}
      actions={
        <div className={styles.monthNav}>
          {month !== thisMonth && (
            <Button
              size="sm"
              onClick={() => {
                // The button leaves with the month it stood for, so focus goes to today rather than the page.
                flushSync(() => showMonth(thisMonth, today))
                grid.current?.querySelector<HTMLElement>(`[data-date="${today}"]`)?.focus()
              }}
            >
              This month
            </Button>
          )}
          <IconButton label="Previous month" onClick={() => showMonth(addMonths(month, -1), addMonths(month, -1))}>
            <ChevronLeft aria-hidden="true" />
          </IconButton>
          <IconButton label="Next month" onClick={() => showMonth(addMonths(month, 1), addMonths(month, 1))}>
            <ChevronRight aria-hidden="true" />
          </IconButton>
        </div>
      }
    >
      <table ref={grid} aria-labelledby={titleId} aria-busy={isFetching} className={styles.grid} data-testid="my-calendar">
        <thead>
          <tr>
            {weekdaysFrom(weekStart).map((weekday) => (
              <th key={weekday} scope="col" className={styles.weekday}>
                <span aria-hidden="true">{weekdayName(weekday, 'short')}</span>
                <span className="visually-hidden">{weekdayName(weekday)}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week[0]}>
              {week.map((date) => {
                const shifts = byDay.get(date) ?? []
                return (
                  <td key={date} className={styles.cell}>
                    <button
                      type="button"
                      data-date={date}
                      tabIndex={date === tabStop ? 0 : -1}
                      aria-label={label(date, shifts)}
                      aria-current={date === today ? 'date' : undefined}
                      aria-pressed={chosen === date}
                      className={cx(styles.day, !inMonth(date) && styles.outside, date === today && styles.today, chosen === date && styles.chosen)}
                      onClick={() => {
                        setFocused(date)
                        setChosen(chosen === date ? null : date)
                      }}
                      onKeyDown={(event) => onKey(event, date)}
                    >
                      <span className={styles.number} aria-hidden="true">
                        {Number(date.slice(8))}
                      </span>
                      {shifts.length > 0 && (
                        <>
                          <span className={styles.ranges} aria-hidden="true">
                            {shifts.slice(0, 2).map((shift) => (
                              <span key={shift.id} className={styles.range}>
                                {formatTimeRangeShort(shift.starts, shift.ends)}
                              </span>
                            ))}
                            {shifts.length > 2 && <span className={styles.more}>+{shifts.length - 2} more</span>}
                          </span>
                          <span className={styles.marks} aria-hidden="true" data-testid="day-mark">
                            {shifts.slice(0, 3).map((shift) => (
                              <span key={shift.id} className={styles.mark} />
                            ))}
                          </span>
                        </>
                      )}
                    </button>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>

      {isError && (
        <EmptyState title="Your shifts could not load" action={<Button onClick={() => void refetch()}>Try again</Button>}>
          Check your connection, then try again.
        </EmptyState>
      )}

      <div aria-live="polite" className={styles.detail}>
        {chosen && (
          <section aria-label={`Shifts on ${formatDate(chosen, 'full')}`} data-testid="calendar-day">
            <h3 className={styles.detailTitle}>{formatDate(chosen, 'full')}</h3>
            {chosenShifts.length === 0 ? (
              <p className={styles.none}>No shift this day.</p>
            ) : (
              <List label={`Your shifts on ${formatDate(chosen, 'full')}`}>
                {chosenShifts.map((shift) => (
                  <ListRow
                    key={shift.id}
                    title={formatTimeRange(shift.starts, shift.ends)}
                    detail={[showPlace ? places.get(shift.locationId) : null, shift.note].filter(Boolean).join(' · ') || undefined}
                    trailing={formatDuration(shiftMinutes(shift, timeZone))}
                  />
                ))}
              </List>
            )}
          </section>
        )}
      </div>
    </Card>
  )
}
