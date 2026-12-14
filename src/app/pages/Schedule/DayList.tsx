import { CalendarX2, Plus, StickyNote, TriangleAlert, Users } from 'lucide-react'
import type { ScheduleWeekResponse, ShiftSummary } from '../../../shared/api.ts'
import { isClosure, minutesByPerson, shiftMinutes, totalMinutes } from '../../../shared/schedule.ts'
import { formatDate, formatDuration, formatTimeRange, weekdayName, weekdayOf, type IsoDate } from '../../../shared/time.ts'
import { cx } from '../../lib/cx.ts'
import { Badge, Button, Card, EmptyState, List, ListRow } from '../../ui/index.ts'
import { isUnsaved } from './data.ts'
import { dayNote, formatHours, initialOf, reasonsByShift, shiftLabel, withReasons } from './labels.ts'
import styles from './Schedule.module.css'

export interface DayListProps {
  week: ScheduleWeekResponse
  days: IsoDate[]
  day: IsoDate
  today: IsoDate
  timeZone: string
  canEdit: boolean
  onSelectDay: (day: IsoDate) => void
  onAdd: (date: IsoDate) => void
  onOpen: (shift: ShiftSummary) => void
}

/** The week for a phone: a strip of seven days, and one day's shifts as a list. */
export function DayList({ week, days, day, today, timeZone, canEdit, onSelectDay, onAdd, onOpen }: DayListProps) {
  const names = new Map(week.people.map((person) => [person.id, person.displayName]))
  const shifts = week.shifts.filter((shift) => shift.date === day)
  const special = week.specialDays.find((entry) => entry.date === day)
  const closed = Boolean(special && isClosure(special))
  const perPerson = minutesByPerson(week.shifts, timeZone)
  const worked = week.people.filter((person) => perPerson.has(person.id))
  const reasons = reasonsByShift(week)
  const away = closed ? [] : week.people.flatMap((person) => {
    const note = dayNote(week, person.id, day)
    return note ? [{ person, note }] : []
  })

  return (
    <div className={styles.dayView}>
      <nav className={styles.strip} aria-label="Days of the week">
        {days.map((date) => {
          const count = week.shifts.filter((shift) => shift.date === date).length
          return (
            <button
              key={date}
              type="button"
              className={cx(styles.stripDay, date === day && styles.stripDayChosen, date === today && styles.stripDayToday)}
              aria-pressed={date === day}
              aria-label={`${formatDate(date, 'full')}${date === today ? ', today' : ''}, ${count === 1 ? '1 shift' : `${count} shifts`}`}
              onClick={() => onSelectDay(date)}
            >
              <span className={styles.stripWeekday}>{weekdayName(weekdayOf(date), 'short')}</span>
              <span className={styles.stripNumber}>{Number(date.slice(8))}</span>
              <span className={cx(styles.stripDot, count > 0 && styles.stripDotOn)} />
            </button>
          )
        })}
      </nav>

      <Card
        flush
        title={formatDate(day, 'full')}
        description={
          <span className={styles.dayMeta} data-testid="day-total">
            {day === today && <Badge tone="accent">Today</Badge>}
            {special && (
              <Badge tone={closed ? 'danger' : 'warning'}>
                {special.label}
                {closed ? ' · Closed' : ` · ${formatTimeRange(special.opens ?? 0, special.closes ?? 0)}`}
              </Badge>
            )}
            <span>
              {shifts.length === 1 ? '1 shift' : `${shifts.length} shifts`} · {formatHours(totalMinutes(shifts, timeZone))}
            </span>
          </span>
        }
      >
        {shifts.length === 0 ? (
          <EmptyState icon={closed ? <CalendarX2 /> : <Users />} title={closed ? 'Closed' : 'Nobody is scheduled'}>
            {closed ? `${special?.label}. This day takes no shifts.` : canEdit ? 'Add the first shift of the day.' : 'No shifts on this day.'}
          </EmptyState>
        ) : (
          <List label={`Shifts on ${formatDate(day, 'full')}`}>
            {shifts.map((shift) => {
              const name = names.get(shift.personId) ?? 'Someone'
              const why = reasons.get(shift.id) ?? []
              return (
                <ListRow
                  key={shift.id}
                  leading={
                    <span className={styles.avatar} aria-hidden="true">
                      {initialOf(name)}
                    </span>
                  }
                  title={
                    <>
                      <span aria-hidden="true">{name}</span>
                      <span className="visually-hidden">{withReasons(shiftLabel(shift, name, timeZone), why)}</span>
                    </>
                  }
                  detail={
                    <span aria-hidden="true" className={styles.rowDetail} data-shift-id={shift.id} data-saving={isUnsaved(shift) || undefined}>
                      {formatTimeRange(shift.starts, shift.ends)}
                      {shift.note && (
                        <>
                          <StickyNote className={styles.chipNote} />
                          {shift.note}
                        </>
                      )}
                      {why.map((reason) => (
                        <span key={reason} className={styles.rowConflict} data-conflict>
                          <TriangleAlert className={styles.chipNote} />
                          {reason}
                        </span>
                      ))}
                    </span>
                  }
                  trailing={<span aria-hidden="true">{formatDuration(shiftMinutes(shift, timeZone))}</span>}
                  onClick={canEdit && !isUnsaved(shift) ? () => onOpen(shift) : undefined}
                />
              )
            })}
          </List>
        )}
      </Card>

      {canEdit && !closed && (
        <Button variant="primary" fullWidth icon={<Plus aria-hidden="true" />} onClick={() => onAdd(day)}>
          Add shift
        </Button>
      )}

      {away.length > 0 && (
        <Card flush title="Not available" description="Time off and availability for this day.">
          <List label={`Not available on ${formatDate(day, 'full')}`}>
            {away.map(({ person, note }) => (
              <ListRow
                key={person.id}
                title={person.displayName}
                trailing={<Badge tone={note.kind === 'time_off' ? 'warning' : 'neutral'}>{note.text}</Badge>}
              />
            ))}
          </List>
        </Card>
      )}

      {worked.length > 0 && (
        <Card flush title="Hours this week" description={`${formatHours(totalMinutes(week.shifts, timeZone))} in total`}>
          <List label="Hours this week by person">
            {worked.map((person) => (
              <ListRow
                key={person.id}
                title={person.displayName}
                trailing={<span data-testid={`total-${person.id}`}>{formatHours(perPerson.get(person.id) ?? 0)}</span>}
              />
            ))}
          </List>
        </Card>
      )}
    </div>
  )
}
