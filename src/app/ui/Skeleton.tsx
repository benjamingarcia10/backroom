import type { CSSProperties } from 'react'
import { cx } from '../lib/cx.ts'
import styles from './Skeleton.module.css'

export interface SkeletonProps {
  /** Any CSS length. Match the content it stands in for, so nothing jumps when it arrives. */
  width?: CSSProperties['width']
  height?: CSSProperties['height']
  round?: boolean
  className?: string
}

export function Skeleton({ width = '100%', height = '1em', round = false, className }: SkeletonProps) {
  return <span className={cx(styles.skeleton, round && styles.round, className)} style={{ width, height }} aria-hidden="true" />
}
