import { useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router'
import { ArrowLeftRight, Inbox, Send, TriangleAlert } from 'lucide-react'
import type { TradeView } from '../../../shared/api.ts'
import { conflictReason } from '../../../shared/conflicts.ts'
import { roleAtLeast, type TradeAction } from '../../../shared/domain.ts'
import { tradeDecisionSchema } from '../../../shared/schemas.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { failureMessage, useFormErrors } from '../../lib/form.ts'
import { useSheet, type SheetState } from '../../lib/useSheet.ts'
import { ApiRequestError } from '../../lib/api.ts'
import { Badge, Button, Card, EmptyState, Field, FormSheet, PageHeader, SegmentedControl, Skeleton, Textarea, useToast } from '../../ui/index.ts'
import { initialOf } from '../Schedule/labels.ts'
import { useTrades, useTradeMutations } from './data.ts'
import { describeTradeShift, shiftLine, tradeHeadline, TradeStateBadge } from './labels.tsx'
import styles from './Trades.module.css'

type View = 'waiting' | 'available' | 'mine'

const DESCRIPTIONS: Record<View, string> = {
  waiting: 'Shifts a coworker has taken, waiting for your answer.',
  available: 'Shifts your coworkers are giving away that you are free to work.',
  mine: 'Shifts you offered or took, and what came of them.',
}

export default function TradesPage() {
  const { viewer } = useSession()
  const [params, setParams] = useSearchParams()
  const manages = roleAtLeast(viewer.role, 'manager')
  const query = useTrades()
  const waiting = query.data?.waiting.filter((trade) => trade.actions.includes('approve')).length ?? 0
  const available = query.data?.available.length ?? 0

  const views: Array<{ value: View; label: string }> = [
    ...(manages ? [{ value: 'waiting' as const, label: waiting > 0 ? `Approvals (${waiting})` : 'Approvals' }] : []),
    { value: 'available', label: available > 0 ? `Open shifts (${available})` : 'Open shifts' },
    { value: 'mine', label: 'My trades' },
  ]
  const asked = params.get('view')
  const view = views.find((entry) => entry.value === asked)?.value ?? (manages && waiting > 0 ? 'waiting' : 'available')

  return (
    <>
      <PageHeader title="Trades" description={DESCRIPTIONS[view]} />
      <div className={styles.views}>
        <SegmentedControl label="View" options={views} value={view} onChange={(next) => setParams({ view: next }, { replace: true })} />
      </div>
      {query.isPending ? (
        <Card>
          <div className={styles.loading} aria-busy="true">
            <Skeleton height="5rem" />
            <Skeleton height="5rem" />
          </div>
        </Card>
      ) : query.isError ? (
        <Card>
          <EmptyState title="Trades could not load" action={<Button onClick={() => void query.refetch()}>Try again</Button>}>
            Check your connection, then try again.
          </EmptyState>
        </Card>
      ) : (
        <TradeList view={view} trades={query.data[view]} />
      )}
    </>
  )
}

const EMPTY: Record<View, { title: string; body: string; icon: ReactNode }> = {
  waiting: { title: 'Nothing to answer', body: 'When a coworker takes an offered shift, it waits here for your approval.', icon: <Inbox /> },
  available: { title: 'No open shifts', body: 'When a coworker offers a shift you are free to work, it shows up here.', icon: <ArrowLeftRight /> },
  mine: { title: 'No trades yet', body: 'Offer a shift from My shifts on the Schedule page.', icon: <Send /> },
}

function TradeList({ view, trades }: { view: View; trades: TradeView[] }) {
  const { viewer } = useSession()
  const { act } = useTradeMutations()
  const declining = useSheet<TradeView>()
  const toast = useToast()
  const showPlace = new Set(trades.map((trade) => trade.shift.locationId)).size > 1
  const busy = act.isPending ? `${act.variables?.id}:${act.variables?.action}` : null

  if (trades.length === 0) {
    const empty = EMPTY[view]
    return (
      <Card>
        <EmptyState icon={empty.icon} title={empty.title}>
          {empty.body}
        </EmptyState>
      </Card>
    )
  }

  function run(trade: TradeView, action: TradeAction) {
    const override = action === 'approve' && trade.conflicts.length > 0
    act.mutateAsync({ id: trade.id, action, override }).then(
      () => toast({ message: DONE[action](trade), tone: action === 'cancel' ? 'info' : 'success' }),
      (error: unknown) => {
        const conflicts = error instanceof ApiRequestError && error.code === 'conflicts'
        toast({ message: failureMessage(error), tone: conflicts ? 'info' : 'danger' })
      },
    )
  }

  return (
    <Card flush>
      <ul className={styles.trades} aria-label={DESCRIPTIONS[view]}>
        {trades.map((trade) => {
          const label = `${tradeHeadline(trade, viewer.personId)}, ${describeTradeShift(trade.shift)}`
          const taker = trade.taker?.displayName ?? viewer.displayName
          return (
            <li key={trade.id} className={styles.trade} data-testid="trade">
              <div className={styles.head}>
                <span className={styles.avatar} aria-hidden="true">
                  {initialOf(trade.from.displayName)}
                </span>
                <div className={styles.text}>
                  <p className={styles.headline}>{tradeHeadline(trade, viewer.personId)}</p>
                  <p className={styles.when}>
                    <span aria-hidden="true">{shiftLine(trade.shift, showPlace)}</span>
                    <span className="visually-hidden">{describeTradeShift(trade.shift)}</span>
                  </p>
                </div>
                {view === 'available' ? trade.to && <Badge tone="accent">For you</Badge> : <TradeStateBadge state={trade.state} />}
              </div>
              {trade.note && <p className={styles.note}>“{trade.note}”</p>}
              {trade.decisionNote && (
                <p className={styles.note}>
                  {trade.decidedByName ?? 'A manager'}: “{trade.decisionNote}”
                </p>
              )}
              {trade.state === 'declined' && !trade.decisionNote && trade.decidedByName && <p className={styles.note}>Declined by {trade.decidedByName}.</p>}
              {trade.state === 'changed' && <p className={styles.note}>A manager changed this shift after it was offered, so the trade ended.</p>}
              {trade.conflicts.length > 0 && (
                <div className={styles.conflicts} data-testid="trade-conflicts">
                  <p className={styles.conflictsTitle}>
                    <TriangleAlert aria-hidden="true" />
                    {view === 'waiting' ? 'Approving schedules them over this' : 'You cannot take this shift'}
                  </p>
                  <ul className={styles.reasons}>
                    {[...new Set(trade.conflicts.map((conflict) => conflictReason(conflict, view === 'waiting' ? taker : viewer.displayName)))].map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                </div>
              )}
              <Actions trade={trade} view={view} busy={busy} label={label} onRun={run} onDecline={() => declining.show(trade)} />
            </li>
          )
        })}
      </ul>
      <DeclineSheet key={declining.key} sheet={declining} />
    </Card>
  )
}

const DONE: Record<TradeAction, (trade: TradeView) => string> = {
  accept: (trade) => `You took ${trade.from.displayName}'s shift. A manager approves it next.`,
  approve: (trade) => `Approved. The shift is now ${trade.taker?.displayName ?? 'theirs'}.`,
  decline: () => 'Turned down.',
  cancel: () => 'Offer cancelled.',
}

function Actions({
  trade,
  view,
  busy,
  label,
  onRun,
  onDecline,
}: {
  trade: TradeView
  view: View
  busy: string | null
  label: string
  onRun: (trade: TradeView, action: TradeAction) => void
  onDecline: () => void
}) {
  const can = (action: TradeAction) => trade.actions.includes(action)
  const hidden = <span className="visually-hidden">, {label}</span>
  const buttons: ReactNode[] = []
  if (view === 'available') {
    if (can('decline')) buttons.push(<Button key="decline" loading={busy === `${trade.id}:decline`} onClick={() => onRun(trade, 'decline')}>Turn down{hidden}</Button>)
    if (can('accept')) buttons.push(<Button key="accept" variant="primary" loading={busy === `${trade.id}:accept`} onClick={() => onRun(trade, 'accept')}>Take shift{hidden}</Button>)
  } else if (view === 'waiting') {
    if (can('decline')) buttons.push(<Button key="decline" onClick={onDecline}>Decline{hidden}</Button>)
    if (can('approve')) {
      buttons.push(
        <Button key="approve" variant="primary" loading={busy === `${trade.id}:approve`} onClick={() => onRun(trade, 'approve')}>
          {trade.conflicts.length > 0 ? 'Approve anyway' : 'Approve'}
          {hidden}
        </Button>,
      )
    }
    if (!can('approve')) buttons.push(<p key="owner" className={styles.note}>Only an owner can answer this trade.</p>)
  } else if (can('cancel')) {
    buttons.push(<Button key="cancel" loading={busy === `${trade.id}:cancel`} onClick={() => onRun(trade, 'cancel')}>Cancel offer{hidden}</Button>)
  }
  return buttons.length > 0 ? <div className={styles.actions}>{buttons}</div> : null
}

function DeclineSheet({ sheet }: { sheet: SheetState<TradeView> }) {
  const trade = sheet.target
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const errors = useFormErrors()
  const { act } = useTradeMutations()
  const toast = useToast()

  function decline() {
    const parsed = errors.check(tradeDecisionSchema, { note })
    if (!parsed || !trade) return
    setBusy(true)
    act.mutateAsync({ id: trade.id, action: 'decline', note: parsed.note }).then(
      () => {
        toast({ message: `Declined. The shift stays with ${trade.from.displayName}.` })
        sheet.hide()
      },
      (error: unknown) => {
        setBusy(false)
        if (!errors.showServerErrors(error)) toast({ message: failureMessage(error), tone: 'danger' })
      },
    )
  }

  const names = trade ? `${trade.from.displayName} and ${trade.taker?.displayName ?? 'the taker'}` : 'They'
  return (
    <FormSheet
      open={sheet.open}
      onClose={sheet.hide}
      title="Decline this trade?"
      description={trade ? describeTradeShift(trade.shift) : undefined}
      submitLabel="Decline trade"
      busy={busy}
      onSubmit={decline}
    >
      <div ref={errors.ref} className={styles.fields}>
        <Field label="Note (optional)" hint={`${names} see this with the answer.`} error={errors.error('note')}>
          <Textarea
            name="note"
            rows={3}
            maxLength={200}
            value={note}
            onChange={(event) => {
              errors.clear('note')
              setNote(event.target.value)
            }}
            data-autofocus
          />
        </Field>
      </div>
    </FormSheet>
  )
}
