import { Clock } from 'lucide-react'
import type { HoursReport, LocationSummary } from '../../../shared/api.ts'
import { decimalHours } from '../../../shared/schedule.ts'
import { formatDate, formatDuration } from '../../../shared/time.ts'
import { Card, EmptyState, List, ListRow } from '../../ui/index.ts'
import { formatHours } from '../Schedule/labels.ts'
import { shiftTimes } from './labels.ts'
import styles from './Hours.module.css'

export interface MyHoursProps {
  report: HoursReport
  locations: LocationSummary[]
  isCurrent: boolean
}

/** The signed-in person's own published shifts in the period, and their total. */
export function MyHours({ report, locations, isCurrent }: MyHoursProps) {
  const mine = report.people[0]
  const places = new Map(locations.map((place) => [place.id, place.name]))
  const showPlace = locations.length > 1

  if (!mine) {
    return (
      <Card>
        <EmptyState icon={<Clock />} title="No hours in this period">
          {isCurrent
            ? 'Your hours add up here as soon as a manager publishes a week you work in.'
            : 'You had no published shifts in this pay period.'}
        </EmptyState>
      </Card>
    )
  }

  return (
    <>
      <dl className={styles.summary}>
        <div className={styles.stat}>
          <dt>{isCurrent ? 'Scheduled this period' : 'Scheduled'}</dt>
          <dd className={styles.statValue} data-testid={`hours-total-${mine.personId}`}>
            {formatHours(mine.minutes)}
          </dd>
          <dd className={styles.statDetail}>{decimalHours(mine.minutes)} in decimal</dd>
        </div>
        <div className={styles.stat}>
          <dt>Shifts</dt>
          <dd className={styles.statValue}>{mine.shifts.length}</dd>
        </div>
      </dl>
      <Card flush title="Your shifts" description="From the published schedule. A change to a shift changes these hours.">
        <List label="Your shifts in this pay period">
          {mine.shifts.map((shift) => (
            <ListRow
              key={shift.id}
              title={formatDate(shift.date, 'full')}
              detail={[shiftTimes(shift), showPlace ? places.get(shift.locationId) : null].filter(Boolean).join(' · ')}
              trailing={
                <span className={styles.number} data-testid="hours-shift">
                  {formatDuration(shift.minutes)}
                </span>
              }
            />
          ))}
        </List>
      </Card>
    </>
  )
}
