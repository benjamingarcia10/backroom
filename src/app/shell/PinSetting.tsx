import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound } from 'lucide-react'
import type { PinStatusResponse } from '../../shared/api.ts'
import { pinSchema } from '../../shared/schemas.ts'
import { api } from '../lib/api.ts'
import { failureMessage, useFormErrors } from '../lib/form.ts'
import { useSheet } from '../lib/useSheet.ts'
import { Button, Field, FormSheet, Input, useToast } from '../ui/index.ts'
import styles from './AccountSheet.module.css'

const pinKey = ['pin'] as const

/** A person's own PIN for the shop's shared devices, set from their own phone or computer. */
export function PinSetting() {
  const status = useQuery({ queryKey: pinKey, queryFn: () => api<PinStatusResponse>('/pin') })
  const sheet = useSheet<true>()
  const set = status.data?.set ?? false

  return (
    <section className={styles.section}>
      <h2 className={styles.heading}>PIN for shared devices</h2>
      <p className={styles.note} data-testid="pin-status">
        {status.isPending ? 'Checking…' : set ? 'Your PIN is set. Use it on the shop’s tablet.' : 'Set a PIN to tick things off on the shop’s tablet.'}
      </p>
      <Button icon={<KeyRound aria-hidden="true" />} onClick={() => sheet.show(true)} disabled={status.isPending}>
        {set ? 'Change PIN' : 'Set a PIN'}
      </Button>
      <PinForm key={sheet.key} open={sheet.open} onClose={sheet.hide} set={set} />
    </section>
  )
}

function PinForm({ open, onClose, set }: { open: boolean; onClose: () => void; set: boolean }) {
  const [pin, setPin] = useState('')
  const errors = useFormErrors()
  const toast = useToast()
  const client = useQueryClient()
  const save = useMutation({
    mutationFn: (value: string) => api<PinStatusResponse>('/pin', { method: 'PUT', body: { pin: value } }),
    onSuccess: (data) => client.setQueryData(pinKey, data),
  })
  const remove = useMutation({
    mutationFn: () => api<PinStatusResponse>('/pin', { method: 'DELETE' }),
    onSuccess: (data) => client.setQueryData(pinKey, data),
  })

  const submit = () => {
    const parsed = errors.check(pinSchema, { pin })
    if (!parsed) return
    save.mutateAsync(parsed.pin).then(
      () => {
        toast({ message: 'PIN saved.', tone: 'success' })
        onClose()
      },
      (error: unknown) => {
        if (!errors.showServerErrors(error)) toast({ message: failureMessage(error), tone: 'danger' })
      },
    )
  }

  return (
    <FormSheet
      open={open}
      onClose={onClose}
      title={set ? 'Change your PIN' : 'Set your PIN'}
      description="4 to 8 digits that are not easy to guess: not 1234, not a birthday. Keep it to yourself: it puts your name on what is done on the shop’s tablet."
      submitLabel="Save PIN"
      onSubmit={submit}
      busy={save.isPending}
      danger={
        set ? (
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() =>
              remove.mutateAsync().then(
                () => onClose(),
                (error: unknown) => toast({ message: failureMessage(error), tone: 'danger' }),
              )
            }
          >
            Remove PIN
          </Button>
        ) : undefined
      }
    >
      <div ref={errors.ref}>
        <Field label="PIN" hint="Digits only. It is never shown." error={errors.error('pin')} required>
          <Input
            name="pin"
            type="password"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            enterKeyHint="done"
            maxLength={8}
            value={pin}
            onChange={(event) => {
              setPin(event.target.value.replace(/\D/g, ''))
              errors.clear('pin')
            }}
            data-autofocus=""
          />
        </Field>
      </div>
    </FormSheet>
  )
}
