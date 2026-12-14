import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import styles from './List.module.css'

/** Rows with hairlines between them. Put it in a `<Card flush>`. */
export function List({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <ul className={styles.list} aria-label={label}>
      {children}
    </ul>
  )
}

export interface ListRowProps {
  title: ReactNode
  /** A second, quieter line. */
  detail?: ReactNode
  /** Sits before the text: an avatar or an icon. */
  leading?: ReactNode
  /** Sits after the text: a badge or a value. */
  trailing?: ReactNode
  /** Makes the whole row a button that opens the thing it names. */
  onClick?: () => void
}

export function ListRow({ title, detail, leading, trailing, onClick }: ListRowProps) {
  const content = (
    <>
      {leading && <span className={styles.leading}>{leading}</span>}
      <span className={styles.text}>
        <span className={styles.title}>{title}</span>
        {detail && <span className={styles.detail}>{detail}</span>}
      </span>
      {trailing && <span className={styles.trailing}>{trailing}</span>}
      {onClick && <ChevronRight className={styles.chevron} aria-hidden="true" />}
    </>
  )
  return (
    <li className={styles.item}>
      {onClick ? (
        <button type="button" className={styles.row} onClick={onClick}>
          {content}
        </button>
      ) : (
        <div className={styles.row}>{content}</div>
      )}
    </li>
  )
}
