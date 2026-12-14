import { useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import type { ScheduleWeekResponse, ShiftSummary, ShiftTemplateSummary } from '../../../shared/api.ts'
import { isClosure, shiftMinutes } from '../../../shared/schedule.ts'
import { shiftSchema } from '../../../shared/schemas.ts'
import {
  endsNextDay,
  formatDate,
  formatDuration,
  formatTimeRange,
  parseTimeInput,
  toTimeInput,
  type IsoDate,
} from '../../../shared/time.ts'
import { ApiRequestError } from '../../lib/api.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { cx } from '../../lib/cx.ts'
import { failureMessage, useFormErrors } from '../../lib/form.ts'
import type { SheetState } from '../../lib/useSheet.ts'
import { Button, Field, FormSheet, Input, Select, useToast } from '../../ui/index.ts'
import { ShiftTasks } from '../Today/ShiftTasks.tsx'
import { isUnsaved, nextUnsavedId, type ShiftFields, type WeekMutations } from './data.ts'
import styles from './Schedule.module.css'

export type EditorTarget = { mode: 'add'; personId?: string; date: IsoDate } | { mode: 'edit'; shift: ShiftSummary }

export interface ShiftEditorProps {
  sheet: SheetState<EditorTarget>
  week: ScheduleWeekResponse
  days: IsoDate[]
  templates: ShiftTemplateSummary[]
  /** The times a new shift starts with when the business has no templates. */
  fallbackTimes: { starts: number; ends: number }
  timeZone: string
  mutations: WeekMutations
}

interface Form {
  personId: string
  date: IsoDate
  starts: string
  ends: string
  note: string
}

function formFor(target: EditorTarget | null, props: ShiftEditorProps): Form {
  if (target?.mode === 'edit') {
    const { shift } = target
    return { personId: shift.personId, date: shift.date, starts: toTimeInput(shift.starts), ends: toTimeInput(shift.ends), note: shift.note ?? '' }
  }
  const times = props.templates[0] ?? props.fallbackTimes
  return {
    personId: target?.personId ?? '',
    date: target?.date ?? props.days[0] ?? '',
    starts: toTimeInput(times.starts),
    ends: toTimeInput(times.ends),
    note: '',
  }
}

/**
 * Adds or changes one shift. It is a sheet on a phone and a dialog on a
 * laptop. Changing the person or the day here is also how a shift moves
 * without dragging.
 */
export function ShiftEditor(props: ShiftEditorProps) {
  const { sheet, week, days, templates, timeZone, mutations } = props
  const target = sheet.target
  const editing = target?.mode === 'edit' ? target.shift : null
  const [form, setForm] = useState(() => formFor(target, props))
  const [conflict, setConflict] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const errors = useFormErrors()
  const toast = useToast()
  const tasksOn = useSession().business.modules.includes('tasks')

  const starts = parseTimeInput(form.starts)
  const ends = parseTimeInput(form.ends)
  const closedDays = new Map(week.specialDays.filter(isClosure).map((day) => [day.date, day.label]))
  const set = (change: Partial<Form>) => {
    for (const path of Object.keys(change)) errors.clear(path)
    setForm((current) => ({ ...current, ...change }))
  }

  function failed(error: unknown) {
    setBusy(false)
    if (error instanceof ApiRequestError && error.code === 'stale') {
      setConflict(error.message)
      return
    }
    if (!errors.showServerErrors(error)) toast({ message: failureMessage(error), tone: 'danger' })
  }

  function save() {
    const parsed = errors.check(shiftSchema, {
      locationId: week.locationId,
      personId: form.personId,
      date: form.date,
      starts: starts ?? undefined,
      ends: ends ?? undefined,
      note: form.note,
    })
    if (!parsed) return
    const { locationId: _locationId, ...fields } = parsed
    setBusy(true)
    // The promise settles whatever happens to this sheet meanwhile, so a refusal is never dropped.
    const saved = editing
      ? mutations.update.mutateAsync({ id: editing.id, version: editing.version, fields })
      : mutations.create.mutateAsync({ fields, unsavedId: nextUnsavedId() })
    saved.then(sheet.hide, failed)
  }

  function remove() {
    if (!editing) return
    const { id, version, ...fields } = editing
    const restore = () =>
      mutations.create
        .mutateAsync({ fields: fields satisfies ShiftFields, unsavedId: nextUnsavedId() })
        .catch((error: unknown) => toast({ message: failureMessage(error), tone: 'danger' }))
    mutations.remove.mutateAsync({ id, version }).then(
      () => toast({ message: 'Shift removed.', action: { label: 'Undo', onAction: () => void restore() } }),
      (error: unknown) => toast({ message: failureMessage(error), tone: 'danger' }),
    )
    sheet.hide()
  }

  async function reload() {
    await mutations.reload()
    sheet.hide()
  }

  const length =
    starts !== null && ends !== null && starts !== ends && form.date
      ? `${formatDuration(shiftMinutes({ date: form.date, starts, ends }, timeZone))}${endsNextDay(starts, ends) ? ', ends the next day' : ''}`
      : null

  return (
    <FormSheet
      open={sheet.open}
      onClose={sheet.hide}
      title={editing ? 'Edit shift' : 'Add a shift'}
      submitLabel={editing ? 'Save changes' : 'Add shift'}
      busy={busy}
      onSubmit={save}
      danger={
        editing && (
          <Button variant="ghost" className={styles.removeShift} onClick={remove}>
            Remove shift
          </Button>
        )
      }
    >
      <div ref={errors.ref} className={styles.editor}>
        {conflict && (
          <div className={styles.conflict} role="alert">
            <TriangleAlert aria-hidden="true" />
            <p>{conflict}</p>
            <Button size="sm" onClick={() => void reload()}>
              Reload
            </Button>
          </div>
        )}

        {templates.length > 0 && (
          <fieldset className={styles.templates}>
            <legend className={styles.templatesLegend}>Usual shifts</legend>
            <div className={styles.templateList}>
              {templates.map((template) => {
                const chosen = template.starts === starts && template.ends === ends
                return (
                  <button
                    key={template.id}
                    type="button"
                    className={cx(styles.template, chosen && styles.templateChosen)}
                    aria-pressed={chosen}
                    onClick={() => set({ starts: toTimeInput(template.starts), ends: toTimeInput(template.ends) })}
                  >
                    <span className={styles.templateName}>{template.name}</span>
                    <span className={styles.templateTimes}>{formatTimeRange(template.starts, template.ends)}</span>
                  </button>
                )
              })}
            </div>
          </fieldset>
        )}

        <Field label="Person" error={errors.error('personId')} required>
          <Select name="personId" value={form.personId} onChange={(event) => set({ personId: event.target.value })} required data-autofocus>
            <option value="" disabled>
              Choose a person
            </option>
            {week.people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.displayName}
              </option>
            ))}
          </Select>
        </Field>

        <Field label="Day" error={errors.error('date')} required>
          <Select name="date" value={form.date} onChange={(event) => set({ date: event.target.value })} required>
            {days.map((day) => (
              <option key={day} value={day} disabled={closedDays.has(day) && day !== editing?.date}>
                {formatDate(day, 'full')}
                {closedDays.has(day) ? ` (${closedDays.get(day)}, closed)` : ''}
              </option>
            ))}
          </Select>
        </Field>

        <div className={styles.times}>
          <Field label="Starts" error={errors.error('starts')} required>
            <Input type="time" name="starts" value={form.starts} onChange={(event) => set({ starts: event.target.value })} required />
          </Field>
          <Field label="Ends" error={errors.error('ends')} required>
            <Input type="time" name="ends" value={form.ends} onChange={(event) => set({ ends: event.target.value })} required />
          </Field>
        </div>
        <p className={styles.length} data-testid="shift-length" aria-live="polite">
          {length ?? 'Enter a start and an end time.'}
        </p>

        <Field label="Note (optional)" error={errors.error('note')}>
          <Input
            name="note"
            value={form.note}
            onChange={(event) => set({ note: event.target.value })}
            maxLength={200}
            autoComplete="off"
            enterKeyHint="done"
          />
        </Field>

        {tasksOn && editing && !isUnsaved(editing) && <ShiftTasks shift={editing} locationId={week.locationId} />}
      </div>
    </FormSheet>
  )
}
