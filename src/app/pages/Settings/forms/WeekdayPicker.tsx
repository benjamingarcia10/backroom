import { weekdayName, weekdaysFrom } from '../../../../shared/time.ts'
import styles from './forms.module.css'

export interface WeekdayPickerProps {
  legend: string
  /** 0 is Sunday. */
  value: number[]
  onChange: (weekdays: number[]) => void
  /** The business's first day of the week, which comes first here. */
  weekStart: number
  error?: string
  /** Prefixes each checkbox's name, for a form with two pickers. */
  name?: string
}

/** Seven toggles in the business's week order. The short name shows and the full name is read out. */
export function WeekdayPicker({ legend, value, onChange, weekStart, error, name = 'weekday' }: WeekdayPickerProps) {
  const errorId = `${name}-error`
  return (
    <fieldset className={styles.group} aria-describedby={error ? errorId : undefined}>
      <legend className={styles.legend}>{legend}</legend>
      <div className={styles.weekdays}>
        {weekdaysFrom(weekStart).map((weekday) => (
          <label key={weekday} className={styles.weekday}>
            <input
              type="checkbox"
              className="visually-hidden"
              name={`${name}.${weekday}`}
              checked={value.includes(weekday)}
              aria-label={weekdayName(weekday)}
              aria-invalid={error ? true : undefined}
              onChange={(event) =>
                onChange(event.target.checked ? [...value, weekday].toSorted((a, b) => a - b) : value.filter((day) => day !== weekday))
              }
            />
            <span aria-hidden="true">{weekdayName(weekday, 'short')}</span>
          </label>
        ))}
      </div>
      <p id={errorId} className={styles.error} role="alert">
        {error}
      </p>
    </fieldset>
  )
}
