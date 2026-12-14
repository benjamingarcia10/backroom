import { useMemo, type ReactNode } from 'react'
import { renderMarkdown } from '../lib/markdown.ts'
import { cx } from '../lib/cx.ts'
import styles from './Markdown.module.css'

/*
 * Not exported from index.ts on purpose: it brings the Markdown parser, and
 * only the pages that show Markdown should download it.
 */

export interface ProseProps {
  children: ReactNode
  /** `reading` is the long-form size for handbook pages. `compact` fits a card or a feed. */
  size?: 'reading' | 'compact'
  className?: string
}

/** Typography for rendered Markdown. Use it around `renderMarkdown(...).content`. */
export function Prose({ children, size = 'compact', className }: ProseProps) {
  return <div className={cx(styles.prose, styles[size], className)}>{children}</div>
}

/** Markdown typed by a person, rendered safely. */
export function Markdown({ source, size, className }: { source: string } & Omit<ProseProps, 'children'>) {
  const content = useMemo(() => renderMarkdown(source).content, [source])
  return (
    <Prose size={size} className={className}>
      {content}
    </Prose>
  )
}
