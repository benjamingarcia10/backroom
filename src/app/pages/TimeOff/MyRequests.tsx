import { useState } from 'react'
import { CalendarOff, Plus } from 'lucide-react'
import type { TimeOffSummary, Viewer } from '../../../shared/api.ts'
import { canCancelTimeOff } from '../../../shared/domain.ts'
import { timeOffRequestSchema } from '../../../shared/schemas.ts'
import { isIsoDate, type IsoDate } from '../../../shared/time.ts'
import { failureMessage, useFormErrors } from '../../lib/form.ts'
import { useSheet, type SheetState } from '../../lib/useSheet.ts'
import { Button, Card, Dialog, EmptyState, Field, FormSheet, Input, Skeleton, useToast } from '../../ui/index.ts'
import { useMyTimeOff, useTimeOffMutations } from './data.ts'
import { dayCount, describeDays, describeShift, formatDays, StateBadge } from './labels.tsx'
import styles from './TimeOff.module.css'

/** The signed-in person's own requests, with the form to ask for more. */
export function MyRequests({ viewer, today }: { viewer: Viewer; today: IsoDate }) {
  const query = useMyTimeOff()
  const { decide } = useTimeOffMutations()
  const form = useSheet<null>()
  const [cancelling, setCancelling] = useState<TimeOffSummary | null>(null)
  const toast = useToast()

  function cancel() {
    if (!cancelling) return
    const request = cancelling
    setCancelling(null)
    decide.mutateAsync({ id: request.id, decision: 'cancel' }).then(
      () => toast({ message: request.state === 'approved' ? 'Time off cancelled. You can be scheduled on those days again.' : 'Request cancelled.' }),
      (error: unknown) => toast({ message: failureMessage(error), tone: 'danger' }),
    )
  }

  const ask = (
    <Button variant="primary" icon={<Plus aria-hidden="true" />} onClick={() => form.show(null)}>
      Request time off
    </Button>
  )

  return (
    <div className={styles.stack}>
      <div className={styles.ask}>{ask}</div>
      <Card flush title="Your requests" description="A manager answers each one. Approved days are kept free on the schedule.">
        {query.isPending ? (
          <div className={styles.loading} aria-busy="true" data-testid="requests-loading">
            <Skeleton height="3.5rem" />
            <Skeleton height="3.5rem" />
          </div>
        ) : query.isError ? (
          <EmptyState title="Your requests could not load" action={<Button onClick={() => void query.refetch()}>Try again</Button>}>
            Check your connection, then try again.
          </EmptyState>
        ) : query.data.requests.length === 0 ? (
          <EmptyState icon={<CalendarOff />} title="No time off requests">
            Ask for the days you need. You will see the answer here.
          </EmptyState>
        ) : (
          <ul className={styles.requests} aria-label="Your time off requests">
            {query.data.requests.map((request) => (
              <li key={request.id} className={styles.request} data-testid="request" data-state={request.state}>
                <div className={styles.requestHead}>
                  <div className={styles.requestText}>
                    <p className={styles.dates}>
                      <span aria-hidden="true">{formatDays(request)}</span>
                      <span className="visually-hidden">{describeDays(request)}</span>
                      <span className={styles.count}>{dayCount(request)}</span>
                    </p>
                    {request.note && <p className={styles.note}>{request.note}</p>}
                  </div>
                  <StateBadge state={request.state} />
                </div>
                {request.state !== 'requested' && request.state !== 'cancelled' && (
                  <p className={styles.answer} data-testid="answer">
                    {request.state === 'approved' ? 'Approved' : 'Declined'}
                    {request.decidedByName ? ` by ${request.decidedByName}` : ''}
                    {request.decisionNote ? `: ${request.decisionNote}` : '.'}
                  </p>
                )}
                {(request.state === 'requested' || request.state === 'approved') && canCancelTimeOff(viewer, { ...request, role: viewer.role }, today) && (
                  <div className={styles.rowActions}>
                    <Button size="sm" loading={decide.isPending && decide.variables?.id === request.id} onClick={() => setCancelling(request)}>
                      {request.state === 'approved' ? 'Cancel time off' : 'Cancel request'}
                      <span className="visually-hidden">, {describeDays(request)}</span>
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <RequestForm key={form.key} sheet={form} today={today} />

      <Dialog
        open={cancelling !== null}
        onClose={() => setCancelling(null)}
        title={cancelling?.state === 'approved' ? 'Cancel this time off?' : 'Cancel this request?'}
        description={cancelling ? describeDays(cancelling) : undefined}
        footer={
          <>
            <Button data-autofocus onClick={() => setCancelling(null)}>
              Keep it
            </Button>
            <Button variant="danger" onClick={cancel}>
              {cancelling?.state === 'approved' ? 'Cancel time off' : 'Cancel request'}
            </Button>
          </>
        }
      >
        <p>
          {cancelling?.state === 'approved'
            ? 'A manager will be able to schedule you on these days again.'
            : 'Your manager will no longer be asked to answer it.'}
        </p>
      </Dialog>
    </div>
  )
}

function RequestForm({ sheet, today }: { sheet: SheetState<null>; today: IsoDate }) {
  const [form, setForm] = useState({ firstDay: '', lastDay: '', note: '' })
  const [busy, setBusy] = useState(false)
  const errors = useFormErrors()
  const { request } = useTimeOffMutations()
  const toast = useToast()

  const set = (change: Partial<typeof form>) => {
    for (const path of Object.keys(change)) errors.clear(path)
    setForm((current) => ({ ...current, ...change }))
  }

  function setFirstDay(firstDay: string) {
    // Most requests are for one day, and a last day before the first is never meant.
    const lastDay = !form.lastDay || form.lastDay < firstDay ? firstDay : form.lastDay
    errors.clear('lastDay')
    set({ firstDay, lastDay })
  }

  function send() {
    const parsed = errors.check(timeOffRequestSchema, form)
    if (!parsed) return
    setBusy(true)
    request.mutateAsync(parsed).then(
      ({ affectedShifts }) => {
        const shifts =
          affectedShifts.length === 0
            ? ''
            : ` You are scheduled on ${affectedShifts.length === 1 ? 'one of those days' : 'some of those days'}: ${affectedShifts.map(describeShift).join('; ')}.`
        toast({ message: `Request sent. A manager will answer it.${shifts}`, tone: 'success' })
        sheet.hide()
      },
      (error: unknown) => {
        setBusy(false)
        if (!errors.showServerErrors(error)) toast({ message: failureMessage(error), tone: 'danger' })
      },
    )
  }

  const complete = isIsoDate(form.firstDay) && isIsoDate(form.lastDay) && form.lastDay >= form.firstDay

  return (
    <FormSheet open={sheet.open} onClose={sheet.hide} title="Request time off" submitLabel="Send request" busy={busy} onSubmit={send}>
      <div ref={errors.ref} className={styles.fields}>
        <div className={styles.dateFields}>
          <Field label="First day" error={errors.error('firstDay')} required>
            <Input type="date" name="firstDay" value={form.firstDay} min={today} onChange={(event) => setFirstDay(event.target.value)} required data-autofocus />
          </Field>
          <Field label="Last day" error={errors.error('lastDay')} required>
            <Input
              type="date"
              name="lastDay"
              value={form.lastDay}
              min={form.firstDay || today}
              onChange={(event) => set({ lastDay: event.target.value })}
              required
            />
          </Field>
        </div>
        <p className={styles.summary} aria-live="polite" data-testid="request-summary">
          {complete ? `${dayCount(form)}: ${describeDays(form)}` : 'Whole days. For one day off, pick the same day twice.'}
        </p>
        <Field label="Note (optional)" hint="Anything your manager should know." error={errors.error('note')}>
          <Input name="note" value={form.note} onChange={(event) => set({ note: event.target.value })} maxLength={200} autoComplete="off" enterKeyHint="send" />
        </Field>
      </div>
    </FormSheet>
  )
}
