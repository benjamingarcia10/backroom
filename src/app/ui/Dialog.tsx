import { useEffect, useId, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { cx } from '../lib/cx.ts'
import { closeDialog } from '../lib/topLayer.ts'
import { IconButton } from './IconButton.tsx'
import { useSheetDrag } from './useSheetDrag.ts'
import styles from './Dialog.module.css'

export interface DialogProps {
  open: boolean
  /** Called on every way out: the close button, Esc, the back gesture, a tap outside, a swipe down. */
  onClose: () => void
  title: string
  description?: ReactNode
  /**
   * Focus starts on the element marked `data-autofocus`: the first field of a
   * form, or the safe choice of a destructive confirmation. React's own
   * `autoFocus` does not work here, because it fires when the hidden dialog
   * mounts and not when it opens.
   */
  children: ReactNode
  /** Actions, primary last. On a phone they stack and fill the width. */
  footer?: ReactNode
  /**
   * `dialog` is a centred panel at every size. `sheet` rises from the bottom
   * edge on a phone and is a centred panel from 900px.
   */
  variant?: 'dialog' | 'sheet'
  /** Set false so a tap outside cannot close it, for a form that would lose typed work. */
  lightDismiss?: boolean
}

const supportsClosedBy = typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype

const touchFirst = () => window.matchMedia('(pointer: coarse)').matches

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  variant = 'dialog',
  lightDismiss = true,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const descriptionId = useId()
  const drag = useSheetDrag(ref, variant === 'sheet')

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      const first = dialog.querySelector<HTMLElement>('[data-autofocus]')
      // On a phone a select that script focused ignores the first tap: its picker opens only once focus has left and come back.
      if (first && !(first instanceof HTMLSelectElement && touchFirst())) first.focus()
    }
    else if (!open && dialog.open) void closeDialog(dialog)
  }, [open])

  function onBackdropPointerDown(event: ReactPointerEvent<HTMLDialogElement>) {
    if (supportsClosedBy || !lightDismiss || event.target !== event.currentTarget) return
    const box = event.currentTarget.getBoundingClientRect()
    const inside =
      event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom
    if (!inside) void closeDialog(event.currentTarget)
  }

  return (
    <dialog
      ref={ref}
      className={cx(styles.dialog, variant === 'sheet' && styles.sheet)}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onClose={onClose}
      onCancel={(event) => {
        // Routes Esc through the same animated close as every other way out.
        event.preventDefault()
        void closeDialog(event.currentTarget)
      }}
      onPointerDown={onBackdropPointerDown}
      {...{ closedby: lightDismiss ? 'any' : 'closerequest' }}
    >
      <div className={styles.panel}>
        <header className={styles.header} {...drag.handle}>
          {variant === 'sheet' && <span className={styles.grabber} aria-hidden="true" />}
          <div className={styles.heading}>
            <h1 id={titleId} className={styles.title}>
              {title}
            </h1>
            {description && (
              <p id={descriptionId} className={styles.description}>
                {description}
              </p>
            )}
          </div>
          <IconButton label="Close" size="sm" onClick={() => ref.current && void closeDialog(ref.current)}>
            <X aria-hidden="true" />
          </IconButton>
        </header>
        <div ref={drag.bodyRef} className={styles.body}>
          {children}
        </div>
        {footer && <footer className={styles.footer}>{footer}</footer>}
      </div>
    </dialog>
  )
}

/** A Dialog that rises from the bottom edge on a phone. Use it for short tasks started from a list. */
export function Sheet(props: Omit<DialogProps, 'variant'>) {
  return <Dialog {...props} variant="sheet" />
}
