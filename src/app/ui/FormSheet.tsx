import { useId, type FormEvent, type ReactNode } from 'react'
import { Button } from './Button.tsx'
import { Sheet } from './Dialog.tsx'
import styles from './FormSheet.module.css'

export interface FormSheetProps {
  open: boolean
  onClose: () => void
  title: string
  description?: ReactNode
  /** Says what saving does: "Send invite", "Save hours". */
  submitLabel: string
  /** Runs the form's own checks, then saves. Show field errors and keep the sheet open on failure. */
  onSubmit: () => void
  /** True while the save is in flight. */
  busy?: boolean
  /** A destructive action for the thing being edited, kept apart from Save. */
  danger?: ReactNode
  /** The fields. Mark the first with `data-autofocus`. */
  children: ReactNode
}

/**
 * A short form in a sheet: it rises from the bottom on a phone and is a
 * centred panel on a laptop. A tap outside does not close it, so typed work
 * is never lost to a stray touch.
 */
export function FormSheet({ open, onClose, title, description, submitLabel, onSubmit, busy, danger, children }: FormSheetProps) {
  const formId = useId()

  function submit(event: FormEvent) {
    event.preventDefault()
    // A sheet can sit inside another form's page, and its submit must not reach that form.
    event.stopPropagation()
    onSubmit()
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      lightDismiss={false}
      footer={
        <>
          {danger && <div className={styles.danger}>{danger}</div>}
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} variant="primary" loading={busy}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <form id={formId} className={styles.form} onSubmit={submit} noValidate>
        {children}
      </form>
    </Sheet>
  )
}
