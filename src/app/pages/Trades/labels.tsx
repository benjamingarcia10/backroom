import { Ban, Check, Clock, Hourglass, PencilLine, Send, X } from 'lucide-react'
import type { TradeShift, TradeView } from '../../../shared/api.ts'
import type { TradeState } from '../../../shared/domain.ts'
import { formatDate, formatTimeRange } from '../../../shared/time.ts'
import { Badge, type BadgeTone } from '../../ui/index.ts'

/** The shift in one line: `Mon, Dec 21 · 9 AM – 5 PM · Main Street`. */
export function shiftLine(shift: TradeShift, showPlace: boolean): string {
  return [formatDate(shift.date, 'medium'), formatTimeRange(shift.starts, shift.ends), showPlace ? shift.locationName : null].filter(Boolean).join(' · ')
}

/** The same shift written out for a sentence and a screen reader. */
export function describeTradeShift(shift: TradeShift): string {
  return `${formatDate(shift.date, 'full')}, ${formatTimeRange(shift.starts, shift.ends)} at ${shift.locationName}`
}

const STATES: Record<TradeState, { label: string; tone: BadgeTone; icon: typeof Clock }> = {
  offered: { label: 'On offer', tone: 'info', icon: Send },
  accepted: { label: 'Waiting for a manager', tone: 'warning', icon: Clock },
  approved: { label: 'Approved', tone: 'success', icon: Check },
  declined: { label: 'Declined', tone: 'danger', icon: X },
  cancelled: { label: 'Cancelled', tone: 'neutral', icon: Ban },
  expired: { label: 'Expired', tone: 'neutral', icon: Hourglass },
  changed: { label: 'Shift changed', tone: 'neutral', icon: PencilLine },
}

export function TradeStateBadge({ state }: { state: TradeState }) {
  const { label, tone, icon: Icon } = STATES[state]
  return (
    <Badge tone={tone} icon={<Icon aria-hidden="true" />}>
      {label}
    </Badge>
  )
}

/** Who gives the shift and who takes it, from where the signed-in person stands. */
export function tradeHeadline(trade: TradeView, viewerId: string): string {
  const taker = trade.taker ? (trade.taker.id === viewerId ? 'you' : trade.taker.displayName) : null
  if (trade.from.id === viewerId) {
    if (taker) return `Your shift, taken by ${taker}`
    return trade.to ? `Your shift, offered to ${trade.to.displayName}` : 'Your shift, offered to anyone'
  }
  if (taker) return `${trade.from.displayName}'s shift, taken by ${taker}`
  return `${trade.from.displayName}'s shift`
}
