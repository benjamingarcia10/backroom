import { useState } from 'react'
import type { MyShift } from '../../../shared/api.ts'
import { tradeOfferSchema } from '../../../shared/schemas.ts'
import { formatDate, formatTimeRange } from '../../../shared/time.ts'
import { failureMessage, useFormErrors } from '../../lib/form.ts'
import type { SheetState } from '../../lib/useSheet.ts'
import { Field, FormSheet, Select, Textarea, useToast } from '../../ui/index.ts'
import { useCoworkers, useTradeMutations } from './data.ts'
import styles from './Trades.module.css'

/**
 * Offers one of your shifts. It starts on "anyone who is free", so offering
 * is one tap to open and one to send.
 */
export function OfferSheet({ sheet }: { sheet: SheetState<MyShift> }) {
  const shift = sheet.target
  const [toPersonId, setToPersonId] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const errors = useFormErrors()
  const coworkers = useCoworkers(sheet.open && shift ? shift.id : null)
  const { offer } = useTradeMutations()
  const toast = useToast()
  const when = shift ? `${formatDate(shift.date, 'full')}, ${formatTimeRange(shift.starts, shift.ends)}` : undefined

  function send() {
    const parsed = errors.check(tradeOfferSchema, { shiftId: shift?.id ?? '', toPersonId, note })
    if (!parsed) return
    setBusy(true)
    offer.mutateAsync(parsed).then(
      () => {
        const to = coworkers.data?.coworkers.find((person) => person.id === parsed.toPersonId)
        toast({ message: to ? `Offered to ${to.displayName}. A manager approves once they take it.` : 'Offered to anyone free to work it.', tone: 'success' })
        sheet.hide()
      },
      (error: unknown) => {
        setBusy(false)
        if (!errors.showServerErrors(error)) toast({ message: failureMessage(error), tone: 'danger' })
      },
    )
  }

  return (
    <FormSheet open={sheet.open} onClose={sheet.hide} title="Offer this shift" description={when} submitLabel="Offer shift" busy={busy} onSubmit={send}>
      <div ref={errors.ref} className={styles.fields}>
        <Field
          label="Offer to"
          hint={coworkers.isError ? 'Coworkers could not load. You can still offer it to anyone.' : 'Only coworkers free to work it are listed.'}
          error={errors.error('toPersonId') ?? errors.error('shiftId')}
        >
          <Select
            name="toPersonId"
            value={toPersonId}
            onChange={(event) => {
              errors.clear('toPersonId')
              setToPersonId(event.target.value)
            }}
          >
            <option value="">Anyone who is free</option>
            {coworkers.data?.coworkers.map((person) => (
              <option key={person.id} value={person.id}>
                {person.displayName}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Note (optional)" hint="Your coworkers and the manager see this." error={errors.error('note')}>
          <Textarea
            name="note"
            rows={2}
            maxLength={200}
            enterKeyHint="done"
            value={note}
            onChange={(event) => {
              errors.clear('note')
              setNote(event.target.value)
            }}
          />
        </Field>
      </div>
    </FormSheet>
  )
}
