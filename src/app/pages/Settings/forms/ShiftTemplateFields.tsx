import type { LocationSummary } from '../../../../shared/api.ts'
import type { FormErrors } from '../../../lib/form.ts'
import { Field, Input, Select } from '../../../ui/index.ts'
import type { ShiftTemplateForm } from './drafts.ts'
import styles from './forms.module.css'
import { WeekdayPicker } from './WeekdayPicker.tsx'

export interface ShiftTemplateFieldsProps {
  form: ShiftTemplateForm
  onChange: (form: ShiftTemplateForm) => void
  errors: FormErrors
  /** The business's first day of the week, which leads the days to choose from. */
  weekStart: number
  prefix?: string
  /** Offers a choice of location when the business has more than one. */
  locations?: LocationSummary[]
  focusFirst?: boolean
}

const NO_LOCATIONS: LocationSummary[] = []

/** A named shift with a start, an end and the days it is offered, such as Opening from 8:00 to 13:00 every day. */
export function ShiftTemplateFields({
  form,
  onChange,
  errors,
  weekStart,
  prefix = '',
  locations = NO_LOCATIONS,
  focusFirst = false,
}: ShiftTemplateFieldsProps) {
  const set = <Key extends keyof ShiftTemplateForm>(key: Key, value: ShiftTemplateForm[Key]) => {
    errors.clear(`${prefix}${key}`)
    onChange({ ...form, [key]: value })
  }

  return (
    <div className={styles.stack}>
      <Field label="Shift name" error={errors.error(`${prefix}name`)} required>
        <Input
          name={`${prefix}name`}
          value={form.name}
          onChange={(event) => set('name', event.target.value)}
          autoComplete="off"
          enterKeyHint="next"
          maxLength={40}
          required
          data-autofocus={focusFirst || undefined}
        />
      </Field>
      <div className={styles.pair}>
        <Field label="Starts" error={errors.error(`${prefix}starts`)} required>
          <Input type="time" name={`${prefix}starts`} value={form.starts} onChange={(event) => set('starts', event.target.value)} required />
        </Field>
        <Field
          label="Ends"
          hint={form.ends && form.starts && form.ends < form.starts ? 'Ends the next day.' : undefined}
          error={errors.error(`${prefix}ends`)}
          required
        >
          <Input type="time" name={`${prefix}ends`} value={form.ends} onChange={(event) => set('ends', event.target.value)} required />
        </Field>
      </div>
      <WeekdayPicker
        legend="Offered on"
        value={form.weekdays}
        onChange={(weekdays) => set('weekdays', weekdays)}
        weekStart={weekStart}
        error={errors.error(`${prefix}weekdays`)}
        name={`${prefix}weekdays`}
      />
      {locations.length > 1 && (
        <Field label="Location" error={errors.error(`${prefix}locationId`)}>
          <Select name={`${prefix}locationId`} value={form.locationId} onChange={(event) => set('locationId', event.target.value)}>
            <option value="">Every location</option>
            {locations.map((location) => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
    </div>
  )
}
