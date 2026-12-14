import type { HTMLAttributes, ReactNode } from 'react'
import { cx } from '../lib/cx.ts'
import styles from './Card.module.css'

export interface CardProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title?: ReactNode
  description?: ReactNode
  /** Controls that belong to the whole card, shown beside the title. */
  actions?: ReactNode
  /** Removes the inner padding, for a list or a table that runs edge to edge. */
  flush?: boolean
}

export function Card({ title, description, actions, flush = false, className, children, ...rest }: CardProps) {
  return (
    <section className={cx(styles.card, className)} {...rest}>
      {(title || actions) && (
        <header className={styles.header}>
          <div className={styles.heading}>
            {title && <h2 className={styles.title}>{title}</h2>}
            {description && <p className={styles.description}>{description}</p>}
          </div>
          {actions && <div className={styles.actions}>{actions}</div>}
        </header>
      )}
      <div className={cx(styles.body, flush && styles.flush)}>{children}</div>
    </section>
  )
}
