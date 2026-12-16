import { useState } from 'react'
import { CalendarDays } from 'lucide-react'
import type { LocationSummary, MyShift, SpecialDaySummary } from '../../shared/api.ts'
import { roleAtLeast } from '../../shared/domain.ts'
import { shiftMinutes, specialDayFor } from '../../shared/schedule.ts'
import {
  formatDate,
  formatDateRange,
  formatDuration,
  formatTimeRange,
  todayIn,
  weekOf,
  weekdayOf,
  type IsoDate,
} from '../../shared/time.ts'
import { useSession } from '../lib/bootstrap.ts'
import { Badge, Card, EmptyState, List, ListRow, PageHeader, Skeleton } from '../ui/index.ts'
import { UnreadCard } from './Announcements/UnreadCard.tsx'
import { useMyShifts, useWorkplace } from './Schedule/data.ts'
import { ShiftLog } from './Today/ShiftLog.tsx'
import { TodayWork } from './Today/TodayWork.tsx'
import styles from './TodayPage.module.css'

/** Today's hours for one location: a special day wins over the usual hours, and its own entry wins over "every location". */
function hoursToday(location: LocationSummary, today: IsoDate, specialDays: SpecialDaySummary[]) {
  const special = specialDayFor(today, location.id, specialDays)
  if (special) return { label: special.label, opens: special.opens, closes: special.closes }
  const usual = location.hours.find((day) => day.weekday === weekdayOf(today))
  return { label: null, opens: usual?.opens ?? null, closes: usual?.closes ?? null }
}

/**
 * The locations the Open today card lists. Staff in a business with several
 * locations see where they work today, or else where their next shift is, and
 * nothing when they have none. Everyone else sees every location.
 * This is a convenience, not an access control: opening hours are not private
 * and `/api/workplace` sends every location. The enforced filter is the
 * checklists', in the Worker (`ownPart` in `src/worker/tasks/day.ts`).
 */
function placesShown(locations: LocationSummary[], mine: MyShift[] | undefined, today: IsoDate): LocationSummary[] | undefined {
  if (locations.length < 2) return locations
  if (!mine) return undefined
  const todays = mine.filter((shift) => shift.date === today)
  const ids = new Set((todays.length > 0 ? todays : mine.filter((shift) => shift.date > today).slice(0, 1)).map((shift) => shift.locationId))
  return locations.filter((location) => ids.has(location.id))
}

export default function TodayPage() {
  const { business, viewer, device } = useSession()
  const [now] = useState(() => new Date())
  const today = todayIn(business.timeZone, now)
  const week = weekOf(today, business.weekStart)
  const workplace = useWorkplace()
  const scheduled = business.modules.includes('schedule')
  // A shared device is nobody's, so it has no shifts of its own to show.
  const mine = useMyShifts(scheduled && !device)
  const shifts = mine.data?.shifts ?? []
  const todays = shifts.filter((shift) => shift.date === today)
  const next = shifts.find((shift) => shift.date > today)
  // A person's locations come from their published shifts, so without the schedule module everyone sees every location.
  const ownPlaces = scheduled && !device && !roleAtLeast(viewer.role, 'manager')
  const all = workplace.data?.locations
  const shown = all && ownPlaces && !mine.isError ? placesShown(all, mine.data?.shifts, today) : all
  const place = (shift: MyShift) =>
    (workplace.data?.locations.length ?? 0) > 1 ? workplace.data?.locations.find((location) => location.id === shift.locationId)?.name : undefined

  return (
    <>
      <PageHeader
        title="Today"
        description={
          <>
            <span data-testid="today-date">{formatDate(today, 'full')}</span>
            <span className={styles.week} data-testid="today-week">
              Week of {formatDateRange(week, 'medium')}
            </span>
          </>
        }
      />
      <div className={styles.grid}>
        {!device && (
          <Card title="Your shift" flush={todays.length > 0}>
            {todays.length > 0 ? (
              <List label="Your shifts today">
                {todays.map((shift) => (
                  <ListRow
                    key={shift.id}
                    title={formatTimeRange(shift.starts, shift.ends)}
                    detail={[place(shift), shift.note].filter(Boolean).join(' · ') || undefined}
                    trailing={formatDuration(shiftMinutes(shift, business.timeZone))}
                  />
                ))}
              </List>
            ) : (
              <EmptyState icon={<CalendarDays />} title="No shift today">
                {next
                  ? `Your next shift is ${formatDate(next.date, 'full')}, ${formatTimeRange(next.starts, next.ends)}.`
                  : 'Your shifts appear here once the schedule is published.'}
              </EmptyState>
            )}
          </Card>
        )}
        <ShiftLog />
        <TodayWork />
        <OpenToday locations={shown} specialDays={workplace.data?.specialDays ?? []} today={today} failed={workplace.isError} />
        {business.modules.includes('announcements') && <UnreadCard />}
      </div>
    </>
  )
}

interface OpenTodayProps {
  /** Undefined while loading. An empty list hides the card. */
  locations: LocationSummary[] | undefined
  specialDays: SpecialDaySummary[]
  today: IsoDate
  failed: boolean
}

function OpenToday({ locations, specialDays, today, failed }: OpenTodayProps) {
  if (locations?.length === 0) return null
  return (
    <Card title="Open today" aria-label="Open today" flush className={styles.locations}>
      {locations ? (
        <List label="Locations">
          {locations.map((location) => {
            const hours = hoursToday(location, today, specialDays)
            return (
              <ListRow
                key={location.id}
                title={location.name}
                detail={hours.label ?? location.address ?? undefined}
                trailing={hours.opens === null || hours.closes === null ? <Badge>Closed</Badge> : formatTimeRange(hours.opens, hours.closes)}
              />
            )
          })}
        </List>
      ) : (
        <div className={styles.loading} aria-busy={!failed}>
          {failed ? 'Opening hours could not load.' : <Skeleton height="2.5rem" />}
        </div>
      )}
    </Card>
  )
}
