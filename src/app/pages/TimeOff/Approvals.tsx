import { useState } from 'react'
import { CalendarCheck, Inbox, TriangleAlert } from 'lucide-react'
import type { TeamTimeOff } from '../../../shared/api.ts'
import { timeOffDecisionSchema } from '../../../shared/schemas.ts'
import { failureMessage, useFormErrors } from '../../lib/form.ts'
import { useSheet, type SheetState } from '../../lib/useSheet.ts'
import { Badge, Button, Card, Dialog, EmptyState, Field, FormSheet, Skeleton, Textarea, useToast } from '../../ui/index.ts'
import { initialOf } from '../Schedule/labels.ts'
import { useTeamTimeOff, useTimeOffMutations } from './data.ts'
import { dayCount, describeDays, describeShift, formatDays } from './labels.tsx'
import styles from './TimeOff.module.css'

/** What a manager answers: requests that are waiting, each with the shifts it would leave open, then the time off already approved. */
export function Approvals() {
  const query = useTeamTimeOff()
  const { decide } = useTimeOffMutations()
  const declining = useSheet<TeamTimeOff>()
  const [revoking, setRevoking] = useState<TeamTimeOff | null>(null)
  const toast = useToast()
  const report = (error: unknown) => toast({ message: failureMessage(error), tone: 'danger' })
  const busyWith = decide.isPending ? decide.variables?.id : undefined

  function approve(request: TeamTimeOff) {
    decide.mutateAsync({ id: request.id, decision: 'approve' }).then(({ affectedShifts }) => {
      const open =
        affectedShifts.length === 0
          ? ''
          : ` ${request.personName} is still scheduled: ${affectedShifts.map(describeShift).join('; ')}. ${affectedShifts.length === 1 ? 'That shift is' : 'Those shifts are'} marked on the schedule.`
      toast({ message: `Approved ${formatDays(request)} for ${request.personName}.${open}`, tone: affectedShifts.length > 0 ? 'info' : 'success' })
    }, report)
  }

  function revoke() {
    if (!revoking) return
    const request = revoking
    setRevoking(null)
    decide.mutateAsync({ id: request.id, decision: 'cancel' }).then(() => toast({ message: `Time off cancelled for ${request.personName}.` }), report)
  }

  if (query.isPending) {
    return (
      <Card>
        <div className={styles.loading} aria-busy="true" data-testid="approvals-loading">
          <Skeleton height="5rem" />
          <Skeleton height="5rem" />
        </div>
      </Card>
    )
  }
  if (query.isError) {
    return (
      <Card>
        <EmptyState title="Requests could not load" action={<Button onClick={() => void query.refetch()}>Try again</Button>}>
          Check your connection, then try again.
        </EmptyState>
      </Card>
    )
  }
  const { pending, upcoming } = query.data

  return (
    <div className={styles.stack}>
      <Card flush title="Waiting for an answer" description={pending.length === 0 ? undefined : 'Oldest first.'}>
        {pending.length === 0 ? (
          <EmptyState icon={<Inbox />} title="Nothing to answer">
            New requests show up here.
          </EmptyState>
        ) : (
          <ul className={styles.requests} aria-label="Requests waiting for an answer">
            {pending.map((request) => (
              <li key={request.id} className={styles.request} data-testid="pending-request">
                <Who request={request} />
                {request.note && <p className={styles.note}>{request.note}</p>}
                <Affected request={request} pending />
                {request.canDecide ? (
                  <div className={styles.rowActions}>
                    <Button onClick={() => declining.show(request)}>
                      Decline<span className="visually-hidden"> {request.personName}, {describeDays(request)}</span>
                    </Button>
                    <Button variant="primary" loading={busyWith === request.id} onClick={() => approve(request)}>
                      Approve<span className="visually-hidden"> {request.personName}, {describeDays(request)}</span>
                    </Button>
                  </div>
                ) : (
                  <p className={styles.answer}>Only an owner can answer this request.</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card flush title="Approved and coming up" description="These days are kept free on the schedule.">
        {upcoming.length === 0 ? (
          <EmptyState icon={<CalendarCheck />} title="No time off coming up" />
        ) : (
          <ul className={styles.requests} aria-label="Approved time off">
            {upcoming.map((request) => (
              <li key={request.id} className={styles.request} data-testid="upcoming-request">
                <Who request={request} />
                <Affected request={request} />
                {request.canDecide && (
                  <div className={styles.rowActions}>
                    <Button size="sm" loading={busyWith === request.id} onClick={() => setRevoking(request)}>
                      Cancel time off<span className="visually-hidden"> for {request.personName}, {describeDays(request)}</span>
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <DeclineForm key={declining.key} sheet={declining} />

      <Dialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        title="Cancel this time off?"
        description={revoking ? `${revoking.personName}, ${describeDays(revoking)}` : undefined}
        footer={
          <>
            <Button data-autofocus onClick={() => setRevoking(null)}>
              Keep it
            </Button>
            <Button variant="danger" onClick={revoke}>
              Cancel time off
            </Button>
          </>
        }
      >
        <p>The days stop being kept free. Tell {revoking?.personName ?? 'them'} yourself, because the app does not send a message.</p>
      </Dialog>
    </div>
  )
}

function Who({ request }: { request: TeamTimeOff }) {
  return (
    <div className={styles.requestHead}>
      <span className={styles.avatar} aria-hidden="true">
        {initialOf(request.personName)}
      </span>
      <div className={styles.requestText}>
        <p className={styles.person}>{request.personName}</p>
        <p className={styles.dates}>
          <span aria-hidden="true">{formatDays(request)}</span>
          <span className="visually-hidden">{describeDays(request)}</span>
          <span className={styles.count}>{dayCount(request)}</span>
        </p>
      </div>
    </div>
  )
}

/** The person's shifts on the days asked for, so the manager knows what a yes leaves to cover. */
function Affected({ request, pending = false }: { request: TeamTimeOff; pending?: boolean }) {
  const shifts = request.affectedShifts
  if (shifts.length === 0) return pending ? <p className={styles.clear}>No shifts on these days.</p> : null
  return (
    <div className={styles.affected} data-testid="affected-shifts">
      <p className={styles.affectedTitle}>
        <TriangleAlert aria-hidden="true" />
        {pending ? 'Scheduled on these days' : 'Still scheduled on these days'}
      </p>
      <ul className={styles.affectedList}>
        {shifts.map((shift) => (
          <li key={shift.id}>
            {describeShift(shift)}
            {!shift.published && <Badge>Draft</Badge>}
          </li>
        ))}
      </ul>
    </div>
  )
}

function DeclineForm({ sheet }: { sheet: SheetState<TeamTimeOff> }) {
  const request = sheet.target
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const errors = useFormErrors()
  const { decide } = useTimeOffMutations()
  const toast = useToast()

  function decline() {
    const parsed = errors.check(timeOffDecisionSchema, { note })
    if (!parsed || !request) return
    setBusy(true)
    decide.mutateAsync({ id: request.id, decision: 'decline', note: parsed.note ?? undefined }).then(
      () => {
        toast({ message: `Declined ${formatDays(request)} for ${request.personName}.` })
        sheet.hide()
      },
      (error: unknown) => {
        setBusy(false)
        if (!errors.showServerErrors(error)) toast({ message: failureMessage(error), tone: 'danger' })
      },
    )
  }

  return (
    <FormSheet
      open={sheet.open}
      onClose={sheet.hide}
      title="Decline this request?"
      description={request ? `${request.personName}, ${describeDays(request)}` : undefined}
      submitLabel="Decline request"
      busy={busy}
      onSubmit={decline}
    >
      <div ref={errors.ref} className={styles.fields}>
        <Field label="Note (optional)" hint={`${request?.personName ?? 'They'} will see this with the answer.`} error={errors.error('note')}>
          <Textarea
            name="note"
            rows={3}
            value={note}
            maxLength={200}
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
