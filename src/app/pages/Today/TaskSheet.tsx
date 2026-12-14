import { useState } from 'react'
import type { DayLocation } from '../../../shared/api.ts'
import { recurringTaskSchema, taskSchema } from '../../../shared/schemas.ts'
import { formatDate, formatTimeRange, weekdayName, weekdayOf, type IsoDate } from '../../../shared/time.ts'
import { failureMessage, useFormErrors } from '../../lib/form.ts'
import type { SheetState } from '../../lib/useSheet.ts'
import { Field, FormSheet, Input, Select, Switch, useToast } from '../../ui/index.ts'
import formStyles from '../Settings/forms/forms.module.css'
import { WeekdayPicker } from '../Settings/forms/WeekdayPicker.tsx'
import { useTaskChanges } from './data.ts'

export interface TaskSheetProps {
  sheet: SheetState<{ locationId?: string }>
  date: IsoDate
  locations: DayLocation[]
  weekStart: number
}

/** Adds a task for the day, optionally on one shift, or a task that repeats every week. */
export function TaskSheet({ sheet, date, locations, weekStart }: TaskSheetProps) {
  const [form, setForm] = useState(() => ({
    title: '',
    locationId: sheet.target?.locationId ?? locations[0]?.id ?? '',
    shiftId: '',
    repeats: false,
    weekdays: [weekdayOf(date)] as number[],
  }))
  const errors = useFormErrors()
  const toast = useToast()
  const changes = useTaskChanges()
  const place = locations.find((entry) => entry.id === form.locationId)
  const set = (change: Partial<typeof form>) => {
    for (const key of Object.keys(change)) errors.clear(key)
    setForm((before) => ({ ...before, ...change }))
  }

  function save() {
    const failed = (error: unknown) => {
      if (!errors.showServerErrors(error)) toast({ message: failureMessage(error), tone: 'danger' })
    }
    if (form.repeats) {
      const body = errors.check(recurringTaskSchema, { title: form.title, locationId: form.locationId, weekdays: form.weekdays })
      if (!body) return
      changes.repeat.mutateAsync(body).then(() => {
        toast({ message: `“${body.title}” repeats every ${body.weekdays.map((day) => weekdayName(day)).join(', ')}.`, tone: 'success' })
        sheet.hide()
      }, failed)
      return
    }
    const body = errors.check(taskSchema, { title: form.title, locationId: form.locationId, date, shiftId: form.shiftId || null })
    if (!body) return
    changes.add.mutateAsync(body).then(() => {
      toast({ message: 'Task added.', tone: 'success' })
      sheet.hide()
    }, failed)
  }

  return (
    <FormSheet
      open={sheet.open}
      onClose={sheet.hide}
      title="Add a task"
      description={form.repeats ? 'It appears on each chosen day from now on.' : formatDate(date, 'full')}
      submitLabel={form.repeats ? 'Add repeating task' : 'Add task'}
      busy={changes.add.isPending || changes.repeat.isPending}
      onSubmit={save}
    >
      <div ref={errors.ref} className={formStyles.stack}>
        <Field label="What needs doing?" error={errors.error('title')} required>
          <Input
            name="title"
            value={form.title}
            onChange={(event) => set({ title: event.target.value })}
            maxLength={120}
            autoComplete="off"
            enterKeyHint="done"
            required
            data-autofocus
          />
        </Field>
        {locations.length > 1 && (
          <Field label="Location" error={errors.error('locationId')} required>
            <Select name="locationId" value={form.locationId} onChange={(event) => set({ locationId: event.target.value, shiftId: '' })}>
              {locations.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Switch name="repeats" checked={form.repeats} onChange={(repeats) => set({ repeats })} label="Repeat every week" />
        {form.repeats ? (
          <WeekdayPicker legend="On these days" value={form.weekdays} onChange={(weekdays) => set({ weekdays })} weekStart={weekStart} error={errors.error('weekdays')} />
        ) : (
          <Field
            label="Shift"
            hint={place && place.shifts.length === 0 ? 'Nobody is on the published schedule here that day.' : 'Leave it on the whole day for anyone on shift.'}
            error={errors.error('shiftId')}
          >
            <Select name="shiftId" value={form.shiftId} onChange={(event) => set({ shiftId: event.target.value })}>
              <option value="">Whole day</option>
              {place?.shifts.map((shift) => (
                <option key={shift.id} value={shift.id}>
                  {shift.personName}, {formatTimeRange(shift.starts, shift.ends)}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
    </FormSheet>
  )
}
