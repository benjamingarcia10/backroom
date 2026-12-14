import { Copy } from 'lucide-react'
import { weekdayName, weekdaysFrom } from '../../../../shared/time.ts'
import type { FormErrors } from '../../../lib/form.ts'
import { Button, Field, Input, Switch } from '../../../ui/index.ts'
import { openWeekdays, type DayForm, type LocationForm } from './drafts.ts'
import styles from './forms.module.css'

export interface LocationFieldsProps {
  form: LocationForm
  onChange: (form: LocationForm) => void
  errors: FormErrors
  /** The dotted path these fields sit under in the request body, such as `locations.0.`. */
  prefix?: string
  /** The weekday the list of hours starts with. */
  weekStart: number
  focusFirst?: boolean
}

/** One place of work: its name, its address and when it is open. */
export function LocationFields({ form, onChange, errors, prefix = '', weekStart, focusFirst = false }: LocationFieldsProps) {
  const open = openWeekdays(form)
  const firstOpen = weekdaysFrom(weekStart).find((weekday) => form.days[weekday]?.open)
  const first = firstOpen === undefined ? undefined : form.days[firstOpen]

  function setDay(weekday: number, change: Partial<DayForm>) {
    // Errors are keyed by a day's place among the open days, so any change to the hours makes them stale.
    for (const path of Object.keys(errors.errors)) if (path.startsWith(`${prefix}hours.`)) errors.clear(path)
    onChange({ ...form, days: form.days.map((day, index) => (index === weekday ? { ...day, ...change } : day)) })
  }

  function copyFirstDay() {
    if (!first) return
    for (const path of Object.keys(errors.errors)) if (path.startsWith(`${prefix}hours.`)) errors.clear(path)
    onChange({
      ...form,
      days: form.days.map((day) => (day.open ? { ...day, opens: first.opens, closes: first.closes } : day)),
    })
  }

  return (
    <div className={styles.stack}>
      <Field label="Location name" hint="What the team calls it, such as Main Street." error={errors.error(`${prefix}name`)} required>
        <Input
          name={`${prefix}name`}
          value={form.name}
          onChange={(event) => {
            errors.clear(`${prefix}name`)
            onChange({ ...form, name: event.target.value })
          }}
          autoComplete="off"
          enterKeyHint="next"
          maxLength={80}
          required
          data-autofocus={focusFirst || undefined}
        />
      </Field>
      <Field label="Address (optional)" error={errors.error(`${prefix}address`)}>
        <Input
          name={`${prefix}address`}
          value={form.address}
          onChange={(event) => onChange({ ...form, address: event.target.value })}
          autoComplete="street-address"
          enterKeyHint="next"
          maxLength={200}
        />
      </Field>

      <fieldset className={styles.group}>
        <legend className={styles.legend}>Opening hours</legend>
        <div className={styles.hours}>
          {weekdaysFrom(weekStart).map((weekday) => {
            const day = form.days[weekday]
            if (!day) return null
            const name = weekdayName(weekday)
            const index = open.indexOf(weekday)
            const opensError = errors.error(`${prefix}hours.${index}.opens`)
            const closesError = errors.error(`${prefix}hours.${index}.closes`)
            const errorId = `${prefix}hours-${weekday}-error`
            return (
              <div key={weekday} className={styles.day}>
                <div className={styles.dayHead}>
                  <Switch
                    checked={day.open}
                    onChange={(checked) => setDay(weekday, { open: checked })}
                    label={name}
                    name={`${prefix}open.${weekday}`}
                  />
                  {!day.open && <span className={styles.closed}>Closed</span>}
                </div>
                {day.open ? (
                  <div className={styles.times}>
                    <Input
                      type="time"
                      name={`${prefix}opens.${weekday}`}
                      aria-label={`${name} opens`}
                      aria-invalid={opensError ? true : undefined}
                      aria-describedby={opensError ? errorId : undefined}
                      value={day.opens}
                      onChange={(event) => setDay(weekday, { opens: event.target.value })}
                      required
                    />
                    <span className={styles.dash} aria-hidden="true">
                      to
                    </span>
                    <Input
                      type="time"
                      name={`${prefix}closes.${weekday}`}
                      aria-label={`${name} closes`}
                      aria-invalid={closesError ? true : undefined}
                      aria-describedby={closesError ? errorId : undefined}
                      value={day.closes}
                      onChange={(event) => setDay(weekday, { closes: event.target.value })}
                      required
                    />
                  </div>
                ) : (
                  <span className={styles.closedWide}>Closed</span>
                )}
                <p id={errorId} className={styles.error} role="alert">
                  {opensError ?? closesError}
                </p>
              </div>
            )
          })}
        </div>
        <div className={styles.hoursActions}>
          <Switch
            checked={form.pastMidnight}
            onChange={(pastMidnight) => {
              for (const path of Object.keys(errors.errors)) if (path.startsWith(`${prefix}hours.`)) errors.clear(path)
              onChange({ ...form, pastMidnight })
            }}
            label="Open past midnight"
            description="Lets a closing time fall on the next day."
            name={`${prefix}pastMidnight`}
          />
          {open.length > 1 && firstOpen !== undefined && (
            <Button size="sm" variant="ghost" icon={<Copy aria-hidden="true" />} onClick={copyFirstDay}>
              Copy {weekdayName(firstOpen)} to every open day
            </Button>
          )}
        </div>
      </fieldset>
    </div>
  )
}
