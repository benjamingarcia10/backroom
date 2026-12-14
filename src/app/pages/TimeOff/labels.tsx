import { Ban, Check, Clock, X } from 'lucide-react'
import type { AffectedShift, TimeOffSummary } from '../../../shared/api.ts'
import type { TimeOffState } from '../../../shared/domain.ts'
import { daysBetween, formatDate, formatDateRange, formatTimeRange } from '../../../shared/time.ts'
import { Badge, type BadgeTone } from '../../ui/index.ts'

type Dates = Pick<TimeOffSummary, 'firstDay' | 'lastDay'>

export function dayCount({ firstDay, lastDay }: Dates): string {
  const days = daysBetween(firstDay, lastDay) + 1
  return days === 1 ? '1 day' : `${days} days`
}

/** The days asked for, such as `Tue, Mar 4` or `Mar 4 – 6`. */
export function formatDays({ firstDay, lastDay }: Dates): string {
  return firstDay === lastDay ? formatDate(firstDay, 'medium') : formatDateRange({ start: firstDay, end: lastDay }, 'short')
}

/** The same, written out for a sentence and a screen reader. */
export function describeDays({ firstDay, lastDay }: Dates): string {
  return firstDay === lastDay ? formatDate(firstDay, 'full') : `${formatDate(firstDay, 'full')} to ${formatDate(lastDay, 'full')}`
}

export function describeShift(shift: AffectedShift): string {
  return `${formatDate(shift.date, 'medium')}, ${formatTimeRange(shift.starts, shift.ends)} at ${shift.locationName}`
}

const STATES: Record<TimeOffState, { label: string; tone: BadgeTone; icon: typeof Clock }> = {
  requested: { label: 'Waiting', tone: 'warning', icon: Clock },
  approved: { label: 'Approved', tone: 'success', icon: Check },
  declined: { label: 'Declined', tone: 'danger', icon: X },
  cancelled: { label: 'Cancelled', tone: 'neutral', icon: Ban },
}

export function StateBadge({ state }: { state: TimeOffState }) {
  const { label, tone, icon: Icon } = STATES[state]
  return (
    <Badge tone={tone} icon={<Icon aria-hidden="true" />}>
      {label}
    </Badge>
  )
}
