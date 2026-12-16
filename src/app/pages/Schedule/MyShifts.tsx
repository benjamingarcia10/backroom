import { useState } from 'react'
import { CalendarDays } from 'lucide-react'
import type { LocationSummary, MyShift, TradeView } from '../../../shared/api.ts'
import { shiftMinutes, totalMinutes } from '../../../shared/schedule.ts'
import { addDays, formatDate, formatDateRange, formatDuration, formatTimeRange, shiftInstants, weekStartOf, type IsoDate } from '../../../shared/time.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { useSheet } from '../../lib/useSheet.ts'
import { Badge, Button, Card, EmptyState, List, ListRow, SegmentedControl, Skeleton } from '../../ui/index.ts'
import { useTrades } from '../Trades/data.ts'
import { TradeStateBadge } from '../Trades/labels.tsx'
import { OfferSheet } from '../Trades/OfferSheet.tsx'
import { useMyShifts } from './data.ts'
import { formatHours, shiftLabel } from './labels.ts'
import { MyCalendar } from './MyCalendar.tsx'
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

type Layout = 'list' | 'calendar'

const LAYOUTS = [
  { value: 'list', label: 'List' },
  { value: 'calendar', label: 'Calendar' },
] as const

/** Remembered on this browser, so the person opens the layout they chose last time. */
const LAYOUT_KEY = 'backroom.my-shifts-layout'

function storedLayout(): Layout {
  try {
    return localStorage.getItem(LAYOUT_KEY) === 'calendar' ? 'calendar' : 'list'
  } catch {
    return 'list'
  }
}

/** The signed-in person's own published shifts: a list from today on, or a month calendar. */
export function MyShifts(props: MyShiftsProps) {
  const [layout, setLayout] = useState(storedLayout)
  const choose = (next: Layout) => {
    setLayout(next)
    try {
      localStorage.setItem(LAYOUT_KEY, next)
    } catch {
      // Private browsing can refuse storage. The choice still holds for this visit.
    }
  }
  return (
    <div className={styles.myShifts}>
      <div className={styles.layouts}>
        <SegmentedControl label="Show my shifts as" options={LAYOUTS} value={layout} onChange={choose} />
      </div>
      {layout === 'calendar' ? <MyCalendar {...props} /> : <ShiftList {...props} />}
    </div>
  )
}

/** Upcoming shifts from today on, a week at a time. */
function ShiftList({ today, weekStart, timeZone, viewerName, locations }: MyShiftsProps) {
  const { data, isPending, isError, refetch } = useMyShifts()
  const { business } = useSession()
  const trading = business.modules.includes('trades')
  const trades = useTrades(trading)
  const offering = useSheet<MyShift>()
  const [now] = useState(() => new Date())
  const openTrades = new Map<string, TradeView>()
  for (const trade of trades.data?.mine ?? []) {
    if (trade.state === 'offered' || trade.state === 'accepted') openTrades.set(trade.shift.id, trade)
  }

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
                  trailing={
                    <span className={styles.shiftTrailing}>
                      {formatDuration(shiftMinutes(shift, timeZone))}
                      {trading && (
                        <TradeControl
                          trade={openTrades.get(shift.id)}
                          started={shiftInstants(shift.date, shift.starts, shift.ends, timeZone).start <= now}
                          label={shiftLabel(shift, viewerName, timeZone)}
                          onOffer={() => offering.show(shift)}
                        />
                      )}
                    </span>
                  }
                />
              ))}
            </List>
          </Card>
        )
      })}
      {trading && <OfferSheet key={offering.key} sheet={offering} />}
    </div>
  )
}

/** An open trade's state, or the button that offers the shift. A shift that has started can no longer be offered. */
function TradeControl({ trade, started, label, onOffer }: { trade: TradeView | undefined; started: boolean; label: string; onOffer: () => void }) {
  if (trade) return <TradeStateBadge state={trade.state} />
  if (started) return null
  return (
    <Button onClick={onOffer}>
      Offer<span className="visually-hidden"> {label}</span>
    </Button>
  )
}
