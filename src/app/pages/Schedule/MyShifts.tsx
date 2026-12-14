import { CalendarDays } from 'lucide-react'
import type { LocationSummary, MyShift } from '../../../shared/api.ts'
import { shiftMinutes, totalMinutes } from '../../../shared/schedule.ts'
import { addDays, formatDate, formatDateRange, formatDuration, formatTimeRange, weekStartOf, type IsoDate } from '../../../shared/time.ts'
import { Badge, Button, Card, EmptyState, List, ListRow, Skeleton } from '../../ui/index.ts'
import { useMyShifts } from './data.ts'
import { formatHours, shiftLabel } from './labels.ts'
import styles from './Schedule.module.css'

export interface MyShiftsProps {
  today: IsoDate
  weekStart: number
  timeZone: string
  viewerName: string
  locations: LocationSummary[]
}

function weekTitle(start: IsoDate, thisWeek: IsoDate): string {
  if (start === thisWeek) return 'This week'
  if (start === addDays(thisWeek, 7)) return 'Next week'
  return `Week of ${formatDateRange({ start, end: addDays(start, 6) })}`
}

/** The signed-in person's own published shifts from today on, a week at a time. */
export function MyShifts({ today, weekStart, timeZone, viewerName, locations }: MyShiftsProps) {
  const { data, isPending, isError, refetch } = useMyShifts()

  if (isPending) {
    return (
      <Card>
        <div className={styles.loadingRows} aria-busy="true">
          <Skeleton height="2.5rem" />
          <Skeleton height="2.5rem" />
          <Skeleton height="2.5rem" />
        </div>
      </Card>
    )
  }
  if (isError) {
    return (
      <Card>
        <EmptyState title="Your shifts could not load" action={<Button onClick={() => void refetch()}>Try again</Button>}>
          Check your connection, then try again.
        </EmptyState>
      </Card>
    )
  }
  if (data.shifts.length === 0) {
    return (
      <Card>
        <EmptyState icon={<CalendarDays />} title="No upcoming shifts">
          Your shifts show up here as soon as a manager publishes a week you work in.
        </EmptyState>
      </Card>
    )
  }

  const weeks = new Map<IsoDate, MyShift[]>()
  for (const shift of data.shifts) {
    const start = weekStartOf(shift.date, weekStart)
    weeks.set(start, [...(weeks.get(start) ?? []), shift])
  }
  const thisWeek = weekStartOf(today, weekStart)
  const places = new Map(locations.map((location) => [location.id, location.name]))
  const showPlace = locations.length > 1

  return (
    <div className={styles.myShifts}>
      {[...weeks].map(([start, shifts]) => {
        const title = weekTitle(start, thisWeek)
        return (
          <Card
            key={start}
            flush
            title={title}
            description={
              <span data-testid={`my-total-${start}`}>
                {shifts.length === 1 ? '1 shift' : `${shifts.length} shifts`} · {formatHours(totalMinutes(shifts, timeZone))}
              </span>
            }
          >
            <List label={`${title}, your shifts`}>
              {shifts.map((shift) => (
                <ListRow
                  key={shift.id}
                  title={
                    <>
                      <span aria-hidden="true">{formatDate(shift.date, 'full')}</span>
                      <span className="visually-hidden">{shiftLabel(shift, viewerName, timeZone)}</span>
                      {shift.date === today && (
                        <span className={styles.todayBadge}>
                          <Badge tone="accent">Today</Badge>
                        </span>
                      )}
                    </>
                  }
                  detail={[
                    formatTimeRange(shift.starts, shift.ends),
                    showPlace ? places.get(shift.locationId) : null,
                    shift.note,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  trailing={formatDuration(shiftMinutes(shift, timeZone))}
                />
              ))}
            </List>
          </Card>
        )
      })}
    </div>
  )
}
