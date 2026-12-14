import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { cx } from '../lib/cx.ts'
import styles from './IconButton.module.css'

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'children'> {
  /** The accessible name. An icon alone says nothing to a screen reader. */
  label: string
  children: ReactNode
  size?: 'md' | 'sm'
}

export function IconButton({ label, size = 'md', type = 'button', className, children, ...rest }: IconButtonProps) {
  return (
    <button type={type} aria-label={label} title={label} className={cx(styles.button, styles[size], className)} {...rest}>
      {children}
    </button>
  )
}
