import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CircleAlert, CircleCheck, Info, X } from 'lucide-react'
import { cx } from '../lib/cx.ts'
import { IconButton } from './IconButton.tsx'
import styles from './Toast.module.css'

export type ToastTone = 'info' | 'success' | 'danger'

export interface ToastOptions {
  message: string
  tone?: ToastTone
  /** One follow-up, such as Undo. It keeps the toast up for longer. */
  action?: { label: string; onAction: () => void }
}

interface ToastItem extends ToastOptions {
  id: number
}

type ShowToast = (options: ToastOptions) => void

const Context = createContext<ShowToast | null>(null)

const VISIBLE_MS = 5000
const VISIBLE_WITH_ACTION_MS = 8000

const icons = { info: Info, success: CircleCheck, danger: CircleAlert } as const

/**
 * Returns a function that shows a short confirmation. A toast never holds
 * the only copy of a message, because it goes away on its own.
 */
export function useToast(): ShowToast {
  const show = useContext(Context)
  if (!show) throw new Error('useToast needs a ToastProvider above it')
  return show
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [announcement, setAnnouncement] = useState('')
  const region = useRef<HTMLElement>(null)
  const nextId = useRef(1)

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id))
  }, [])

  const show = useCallback<ShowToast>((options) => {
    const id = nextId.current++
    setToasts((current) => [...current.slice(-2), { ...options, id }])
    const spoken = options.action ? `${options.message} Actions available.` : options.message
    if ('ariaNotify' in document && typeof document.ariaNotify === 'function') document.ariaNotify(spoken)
    else setAnnouncement(spoken)
  }, [])

  // The region sits in the top layer so a toast shows above an open dialog.
  useEffect(() => {
    const element = region.current
    if (!element || !('showPopover' in element)) return
    const isOpen = element.matches(':popover-open')
    if (toasts.length > 0 && !isOpen) element.showPopover()
    else if (toasts.length === 0 && isOpen) element.hidePopover()
  }, [toasts.length])

  const value = useMemo(() => show, [show])

  return (
    <Context value={value}>
      {children}
      <section ref={region} className={styles.region} aria-label="Notifications" popover="manual">
        {toasts.map((toast) => (
          <ToastView key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </section>
      <output className="visually-hidden">{announcement}</output>
    </Context>
  )
}

function ToastView({ toast, onDismiss }: { toast: ToastItem; onDismiss: (id: number) => void }) {
  const [paused, setPaused] = useState(false)
  const Icon = icons[toast.tone ?? 'info']

  useEffect(() => {
    if (paused) return
    const timer = setTimeout(() => onDismiss(toast.id), toast.action ? VISIBLE_WITH_ACTION_MS : VISIBLE_MS)
    return () => clearTimeout(timer)
  }, [paused, toast.id, toast.action, onDismiss])

  return (
    <div
      className={cx(styles.toast, styles[toast.tone ?? 'info'])}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <Icon className={styles.icon} aria-hidden="true" />
      <p className={styles.message}>{toast.message}</p>
      {toast.action && (
        <button
          type="button"
          className={styles.action}
          onClick={() => {
            toast.action?.onAction()
            onDismiss(toast.id)
          }}
        >
          {toast.action.label}
        </button>
      )}
      <IconButton label="Dismiss" size="sm" className={styles.dismiss} onClick={() => onDismiss(toast.id)}>
        <X aria-hidden="true" />
      </IconButton>
    </div>
  )
}
