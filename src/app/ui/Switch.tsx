import { useId, type InputHTMLAttributes, type ReactNode } from 'react'
import { cx } from '../lib/cx.ts'
import styles from './Switch.module.css'

export interface SwitchProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'onChange' | 'checked'> {
  checked: boolean
  onChange: (checked: boolean) => void
  /** The visible name of the thing being switched. */
  label: ReactNode
  /** One sentence under the label. */
  description?: ReactNode
  /** Puts the switch after the text, for a list of settings. */
  trailing?: boolean
}

/**
 * An on or off setting that takes effect as it is switched. It is a checkbox
 * underneath, so the keyboard and screen readers get the browser's behaviour.
 */
export function Switch({ checked, onChange, label, description, trailing = false, className, ...rest }: SwitchProps) {
  const labelId = useId()
  const descriptionId = useId()
  return (
    <label className={cx(styles.switch, trailing && styles.trailing, className)}>
      <span className={styles.track}>
        <input
          type="checkbox"
          role="switch"
          className={styles.input}
          checked={checked}
          aria-checked={checked}
          aria-labelledby={labelId}
          aria-describedby={description ? descriptionId : undefined}
          onChange={(event) => onChange(event.target.checked)}
          {...rest}
        />
        <span className={styles.thumb} aria-hidden="true" />
      </span>
      <span className={styles.text}>
        <span id={labelId} className={styles.label}>
          {label}
        </span>
        {description && (
          <span id={descriptionId} className={styles.description}>
            {description}
          </span>
        )}
      </span>
    </label>
  )
}
