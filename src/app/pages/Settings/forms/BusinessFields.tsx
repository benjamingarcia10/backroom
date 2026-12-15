import { useMemo } from 'react'
import { weekdayName } from '../../../../shared/time.ts'
import type { FormErrors } from '../../../lib/form.ts'
import { Field, Input, Select } from '../../../ui/index.ts'
import { browserTimeZone, type BusinessForm } from './drafts.ts'
import styles from './forms.module.css'

interface TimeZoneGroup {
  region: string
  zones: Array<{ id: string; city: string }>
}

function timeZoneGroups(selected: string): TimeZoneGroup[] {
  // A browser can report a zone under an older name that its own list leaves out, so both are added.
  const ids = new Set<string>(['UTC', browserTimeZone(), selected, ...Intl.supportedValuesOf('timeZone')])
  const groups = new Map<string, TimeZoneGroup>()
  for (const id of [...ids].filter(Boolean).toSorted()) {
    const [first = id, ...rest] = id.split('/')
    const region = rest.length > 0 ? first : 'Other'
    const city = (rest.length > 0 ? rest.join(' / ') : first).replaceAll('_', ' ')
    const group = groups.get(region) ?? { region, zones: [] }
    group.zones.push({ id, city })
    groups.set(region, group)
  }
  return [...groups.values()]
}

function clockIn(timeZone: string): string | null {
  try {
    return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', weekday: 'long', timeZone }).format(new Date())
  } catch {
    return null
  }
}

export interface BusinessFieldsProps {
  form: BusinessForm
  onChange: (form: BusinessForm) => void
  errors: FormErrors
  /** The dotted path these fields sit under in the request body, such as `business.`. */
  prefix?: string
  focusFirst?: boolean
}

/** Name, time zone and week start. The wizard and Settings both show these. */
export function BusinessFields({ form, onChange, errors, prefix = '', focusFirst = false }: BusinessFieldsProps) {
  const groups = useMemo(() => timeZoneGroups(form.timeZone), [form.timeZone])
  const clock = clockIn(form.timeZone)
  const set = <Key extends keyof BusinessForm>(key: Key, value: BusinessForm[Key]) => {
    errors.clear(`${prefix}${key}`)
    onChange({ ...form, [key]: value })
  }

  return (
    <div className={styles.stack}>
      <Field label="Business name" error={errors.error(`${prefix}name`)} required>
        <Input
          name={`${prefix}name`}
          value={form.name}
          onChange={(event) => set('name', event.target.value)}
          autoComplete="organization"
          enterKeyHint="next"
          maxLength={80}
          required
          data-autofocus={focusFirst || undefined}
        />
      </Field>
      <Field
        label="Time zone"
        hint={clock ? `It is ${clock} there now. Every date and shift time follows this clock.` : undefined}
        error={errors.error(`${prefix}timeZone`)}
        required
      >
        <Select name={`${prefix}timeZone`} value={form.timeZone} onChange={(event) => set('timeZone', event.target.value)} required>
          {groups.map((group) => (
            <optgroup key={group.region} label={group.region}>
              {group.zones.map((zone) => (
                <option key={zone.id} value={zone.id}>
                  {zone.city}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      </Field>
      <Field label="Week starts on" hint="The first column of the schedule. It can only be chosen before the first week is built." error={errors.error(`${prefix}weekStart`)}>
        <Select
          name={`${prefix}weekStart`}
          value={String(form.weekStart)}
          onChange={(event) => set('weekStart', Number(event.target.value))}
        >
          {[1, 2, 3, 4, 5, 6, 0].map((weekday) => (
            <option key={weekday} value={weekday}>
              {weekdayName(weekday)}
            </option>
          ))}
        </Select>
      </Field>
    </div>
  )
}
