import { TriangleAlert } from 'lucide-react'
import styles from './Schedule.module.css'

/** What is wrong with a shift, one reason a line. A manager may save over it, so it warns and does not block. */
export function ConflictNotice({ title, reasons, announce = false }: { title: string; reasons: readonly string[]; announce?: boolean }) {
  return (
    <div className={styles.conflict} role={announce ? 'alert' : undefined} data-testid="conflict-notice">
      <TriangleAlert aria-hidden="true" />
      <div className={styles.conflictText}>
        <p className={styles.conflictTitle}>{title}</p>
        <ul className={styles.conflictReasons}>
          {reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      </div>
    </div>
  )
}
