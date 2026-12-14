import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CalendarDays, ListChecks, Megaphone } from 'lucide-react'
import type { LocationSummary, SpecialDaySummary, WorkplaceResponse } from '../../shared/api.ts'
import { formatDate, formatDateRange, formatTimeRange, todayIn, weekOf, weekdayOf, type IsoDate } from '../../shared/time.ts'
import { api } from '../lib/api.ts'
import { useSession } from '../lib/bootstrap.ts'
import { Badge, Card, EmptyState, List, ListRow, PageHeader, Skeleton } from '../ui/index.ts'
import styles from './TodayPage.module.css'

/** Today's hours for one location: a special day wins over the usual hours, and its own entry wins over "every location". */
function hoursToday(location: LocationSummary, today: IsoDate, specialDays: SpecialDaySummary[]) {
  const special =
    specialDays.find((day) => day.date === today && day.locationId === location.id) ??
    specialDays.find((day) => day.date === today && day.locationId === null)
  if (special) return { label: special.label, opens: special.opens, closes: special.closes }
  const usual = location.hours.find((day) => day.weekday === weekdayOf(today))
  return { label: null, opens: usual?.opens ?? null, closes: usual?.closes ?? null }
}

export default function TodayPage() {
  const { business } = useSession()
  const [now] = useState(() => new Date())
  const today = todayIn(business.timeZone, now)
  const week = weekOf(today, business.weekStart)
  const workplace = useQuery({ queryKey: ['workplace'], queryFn: () => api<WorkplaceResponse>('/workplace') })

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
        <Card title="Your shift">
          <EmptyState icon={<CalendarDays />} title="No shift today">
            Your shifts appear here once the schedule is published.
          </EmptyState>
        </Card>
        <Card title="Tasks">
          <EmptyState icon={<ListChecks />} title="Nothing to do yet">
            Tasks and checklists for the day will be listed here.
          </EmptyState>
        </Card>
        <Card title="Open today" flush className={styles.locations}>
          {workplace.data ? (
            <List label="Locations">
              {workplace.data.locations.map((location) => {
                const hours = hoursToday(location, today, workplace.data.specialDays)
                return (
                  <ListRow
                    key={location.id}
                    title={location.name}
                    detail={hours.label ?? location.address ?? undefined}
                    trailing={
                      hours.opens === null || hours.closes === null ? (
                        <Badge>Closed</Badge>
                      ) : (
                        formatTimeRange(hours.opens, hours.closes)
                      )
                    }
                  />
                )
              })}
            </List>
          ) : (
            <div className={styles.loading} aria-busy={workplace.isPending}>
              {workplace.isPending ? <Skeleton height="2.5rem" /> : 'Opening hours could not load.'}
            </div>
          )}
        </Card>
        <Card title="Announcements">
          <EmptyState icon={<Megaphone />} title="Nothing new">
            Unread announcements will show up here.
          </EmptyState>
        </Card>
      </div>
    </>
  )
}
