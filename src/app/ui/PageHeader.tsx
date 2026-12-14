import type { ReactNode } from 'react'
import styles from './PageHeader.module.css'

export interface PageHeaderProps {
  title: string
  description?: ReactNode
  /** The page's own controls. Keep one primary action at most. */
  actions?: ReactNode
}

/**
 * The heading of a page. The shell moves focus to this h1 after each page
 * change, which is how a screen reader learns the page changed.
 */
export function PageHeader({ title, description, actions }: PageHeaderProps) {
  return (
    <header className={styles.header}>
      <div className={styles.heading}>
        <h1 className={styles.title} tabIndex={-1} data-page-title>
          {title}
        </h1>
        {description && <p className={styles.description}>{description}</p>}
      </div>
      {actions && <div className={styles.actions}>{actions}</div>}
    </header>
  )
}
