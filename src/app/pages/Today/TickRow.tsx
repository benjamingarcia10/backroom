import { useId, useState, type ReactNode } from 'react'
import { CloudOff } from 'lucide-react'
import type { DoneMark } from '../../../shared/api.ts'
import { formatTime, zonedParts } from '../../../shared/time.ts'
import { cx } from '../../lib/cx.ts'
import { usePendingTick } from './tickQueue.ts'
import styles from './Today.module.css'

export interface TickRowProps {
  /** The tick queue's key for this row, from `itemKey` or `taskKey`. */
  tickKey: string
  label: string
  /** The saved state. A tick still on its way to the server shows over it. */
  done: DoneMark | null
  /** False shows the row and who ticked it, with no way to change it. */
  canWork: boolean
  onToggle: (done: boolean) => void
  timeZone: string
  /** A quieter line under the label, such as whose shift a task is on. */
  context?: ReactNode
  /** A control at the end of the row, such as Remove. */
  trailing?: ReactNode
}

/** "Teo Marsh at 9:14 AM", on the business's clock. */
export function doneLine(done: DoneMark, timeZone: string): string {
  return `${done.name ?? 'Someone who has left'} at ${formatTime(zonedParts(new Date(done.at), timeZone).minutes)}`
}

/**
 * One thing to tick off. The whole row is the target, at least 52 px tall,
 * and the tick shows the moment it is tapped.
 */
export function TickRow({ tickKey, label, done, canWork, onToggle, timeZone, context, trailing }: TickRowProps) {
  const id = useId()
  // Only a tick made here animates, not one that was already saved when the page opened.
  const [fresh, setFresh] = useState(false)
  const waiting = usePendingTick(tickKey)
  const checked = waiting ? waiting.done : done !== null
  const failed = waiting?.status === 'failed'

  const status = failed
    ? 'Not saved yet. It will be sent again when you are back online.'
    : waiting
      ? checked
        ? 'You, just now'
        : null
      : done
        ? doneLine(done, timeZone)
        : null

  return (
    <li className={cx(styles.tickRow, checked && styles.tickDone, fresh && styles.tickFresh, !canWork && styles.tickReadOnly)} data-testid="tick-row" data-done={checked || undefined}>
      <label className={styles.tickTarget}>
        <input
          type="checkbox"
          className={styles.box}
          checked={checked}
          disabled={!canWork}
          aria-labelledby={`${id}-label`}
          aria-describedby={[context && `${id}-context`, status && `${id}-status`].filter(Boolean).join(' ') || undefined}
          onChange={(event) => {
            setFresh(event.target.checked)
            onToggle(event.target.checked)
          }}
        />
        <span className={styles.tickText}>
          <span id={`${id}-label`} className={styles.tickLabel}>
            {label}
          </span>
          {context && (
            <span id={`${id}-context`} className={styles.tickContext}>
              {context}
            </span>
          )}
          {status && (
            <span id={`${id}-status`} className={cx(styles.tickStatus, failed && styles.tickFailed)} role={failed ? 'status' : undefined}>
              {failed && <CloudOff aria-hidden="true" />}
              {status}
            </span>
          )}
        </span>
      </label>
      {trailing && <span className={styles.tickTrailing}>{trailing}</span>}
    </li>
  )
}
