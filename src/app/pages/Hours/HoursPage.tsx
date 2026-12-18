import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { ChevronLeft, ChevronRight, CircleAlert, Download } from 'lucide-react'
import { roleAtLeast } from '../../../shared/domain.ts'
import { payPeriodAfter, payPeriodBefore, payPeriodContaining } from '../../../shared/payPeriod.ts'
import { formatDateRange, isIsoDate, todayIn, type DateRange } from '../../../shared/time.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { Button, Card, EmptyState, IconButton, PageHeader, Select, Skeleton } from '../../ui/index.ts'
import { useWorkplace } from '../Schedule/data.ts'
import { exportUrl, isRefusal, useHours, type HoursFilter } from './data.ts'
import { MyHours } from './MyHours.tsx'
import { TeamHours } from './TeamHours.tsx'
import styles from './Hours.module.css'

const ALL = 'all'

export default function HoursPage() {
  const { business, viewer } = useSession()
  const [params, setParams] = useSearchParams()
  const [now] = useState(() => new Date())
  const manages = roleAtLeast(viewer.role, 'manager')
  const workplace = useWorkplace()

  const current = payPeriodContaining(todayIn(business.timeZone, now), business)
  const asked = params.get('period')
  // An address with a date that is no real day must not quietly show another period.
  const badDate = asked !== null && !isIsoDate(asked)
  const period = isIsoDate(asked) ? payPeriodContaining(asked, business) : current
  const askedLocation = params.get('location')
  const locations = workplace.data?.locations ?? []
  const locationId = manages && askedLocation && askedLocation !== ALL ? askedLocation : null
  const filter: HoursFilter = { period: period.start, locationId }
  const query = useHours(filter, !badDate)

  const change = (values: Record<string, string | null>) =>
    setParams(
      (existing) => {
        const next = new URLSearchParams(existing)
        for (const [name, value] of Object.entries(values)) {
          if (value === null) next.delete(name)
          else next.set(name, value)
        }
        return next
      },
      { replace: true },
    )
  const goTo = (range: DateRange) => change({ period: range.start === current.start ? null : range.start })

  const report = query.data
  const showing = report?.period.start === period.start && report.locationId === locationId ? report : undefined

  const header = (
    <PageHeader
      title={manages ? 'Hours' : 'My hours'}
      description={
        manages ? 'Scheduled hours from the published schedule, for each pay period.' : 'Your scheduled hours for each pay period.'
      }
    />
  )
  const refusal = badDate ? 'The address names no real day.' : isRefusal(query.error) ? query.error.message : null
  if (refusal) {
    return (
      <>
        {header}
        <Card>
          <EmptyState
            icon={<CircleAlert />}
            title="These hours cannot be shown"
            action={<Button onClick={() => change({ period: null, location: null })}>Show the current period</Button>}
          >
            {refusal}
          </EmptyState>
        </Card>
      </>
    )
  }

  return (
    <>
      {header}
      <div className={styles.page}>
        <div className={styles.toolbar}>
          <div className={styles.periodNav}>
            <IconButton label="Previous pay period" onClick={() => goTo(payPeriodBefore(period, business))}>
              <ChevronLeft aria-hidden="true" />
            </IconButton>
            <h2 className={styles.range} aria-live="polite" data-testid="period-range">
              <span className={styles.rangeLong}>{formatDateRange(period, 'dated')}</span>
              <span className={styles.rangeShort}>{formatDateRange(period, 'short')}</span>
            </h2>
            <IconButton label="Next pay period" onClick={() => goTo(payPeriodAfter(period, business))}>
              <ChevronRight aria-hidden="true" />
            </IconButton>
            {period.start !== current.start && (
              <Button size="sm" variant="ghost" className={styles.current} onClick={() => goTo(current)}>
                Current
              </Button>
            )}
          </div>

          {manages && locations.length > 1 && (
            <div className={styles.location}>
              <Select aria-label="Location" value={locationId ?? ALL} onChange={(event) => change({ location: event.target.value })}>
                <option value={ALL}>All locations</option>
                {locations.map((place) => (
                  <option key={place.id} value={place.id}>
                    {place.name}
                  </option>
                ))}
              </Select>
            </div>
          )}

          {manages && (
            <div className={styles.actions}>
              <Button icon={<Download aria-hidden="true" />} onClick={() => window.location.assign(exportUrl(filter))}>
                Export CSV
              </Button>
            </div>
          )}
        </div>

        {query.isError && !showing ? (
          <Card>
            <EmptyState title="Hours could not load" action={<Button onClick={() => void query.refetch()}>Try again</Button>}>
              Check your connection, then try again.
            </EmptyState>
          </Card>
        ) : !showing ? (
          <HoursSkeleton />
        ) : manages ? (
          <TeamHours report={showing} locations={locations} period={period} />
        ) : (
          <MyHours report={showing} locations={locations} isCurrent={period.start === current.start} />
        )}
      </div>
    </>
  )
}

function HoursSkeleton() {
  return (
    <Card>
      <div className={styles.loading} aria-busy="true" data-testid="hours-loading">
        <Skeleton height="2.75rem" />
        <Skeleton height="2.75rem" />
        <Skeleton height="2.75rem" />
        <Skeleton height="2.75rem" />
      </div>
    </Card>
  )
}
