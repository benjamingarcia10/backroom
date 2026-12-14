import { useState } from 'react'
import { NotebookPen, Pencil, Plus } from 'lucide-react'
import type { LogFieldView } from '../../../shared/api.ts'
import { LOG_FIELD_KINDS, LOG_KINDS, readNumberInput, type LogFieldKind } from '../../../shared/log.ts'
import { logFieldSchema, logFieldUpdateSchema } from '../../../shared/schemas.ts'
import { failureMessage, useFormErrors } from '../../lib/form.ts'
import { useSheet, type SheetState } from '../../lib/useSheet.ts'
import { Button, Card, EmptyState, Field, FormSheet, IconButton, Input, List, ListRow, ReorderList, Select, Skeleton, Switch, useToast } from '../../ui/index.ts'
import { useLogFieldChanges, useLogFields } from '../Log/data.ts'
import { rangeHint } from '../Log/format.ts'
import logStyles from '../Log/Log.module.css'
import formStyles from './forms/forms.module.css'
import styles from './SettingsPage.module.css'

function describe(field: LogFieldView): string {
  return [LOG_KINDS[field.kind].label, field.required ? 'Required' : undefined, field.kind === 'number' ? rangeHint(field) : undefined].filter(Boolean).join(' · ')
}

/**
 * The business's shift log fields: what staff fill in on each shift. A field
 * is archived rather than deleted, so the days it was filled in keep it.
 */
export function LogFieldsCard() {
  const fields = useLogFields()
  const changes = useLogFieldChanges()
  const toast = useToast()
  const sheet = useSheet<LogFieldView | 'new'>()
  const active = fields.data?.fields.filter((field) => !field.archived) ?? []
  const archived = fields.data?.fields.filter((field) => field.archived) ?? []

  const restore = (field: LogFieldView) =>
    changes.archive.mutateAsync({ id: field.id, archived: false }).then(
      () => toast({ message: `${field.label} is back on the log.`, tone: 'success' }),
      (error: unknown) => toast({ message: failureMessage(error), tone: 'danger' }),
    )

  return (
    <Card
      flush
      id="log-fields"
      title="Shift log fields"
      description="What staff fill in on each shift, in this order. Each field shows on Today for whoever is working."
      actions={
        <Button size="sm" icon={<Plus aria-hidden="true" />} onClick={() => sheet.show('new')} aria-label="Add field">
          Add
        </Button>
      }
      className={styles.listCard}
    >
      {fields.isPending ? (
        <div className={styles.loadingRow} aria-busy="true">
          <Skeleton height="2.5rem" />
        </div>
      ) : fields.isError ? (
        <EmptyState title="The fields could not load" action={<Button onClick={() => void fields.refetch()}>Try again</Button>}>
          Check your connection, then try again.
        </EmptyState>
      ) : active.length === 0 ? (
        <EmptyState icon={<NotebookPen />} title="No fields yet">
          Add the counts, checks and notes your team records on each shift.
        </EmptyState>
      ) : (
        <ReorderList
          label="Shift log fields"
          items={active}
          getKey={(field) => field.id}
          getName={(field) => field.label}
          onReorder={(next) =>
            changes.reorder.mutate(
              next.map((field) => field.id),
              { onError: (error) => toast({ message: failureMessage(error), tone: 'danger' }) },
            )
          }
          renderItem={(field) => (
            <div className={logStyles.fieldRow} data-testid="log-field-row">
              <div className={logStyles.fieldText}>
                <span className={logStyles.fieldLabel}>{field.label}</span>
                <span className={logStyles.fieldDetail}>{describe(field)}</span>
              </div>
              <IconButton label={`Edit ${field.label}`} onClick={() => sheet.show(field)}>
                <Pencil aria-hidden="true" />
              </IconButton>
            </div>
          )}
        />
      )}
      {archived.length > 0 && (
        <List label="Archived fields">
          {archived.map((field) => (
            <ListRow
              key={field.id}
              title={field.label}
              detail={`Archived · ${LOG_KINDS[field.kind].label}`}
              trailing={
                <Button size="sm" variant="ghost" onClick={() => void restore(field)} aria-label={`Restore ${field.label}`}>
                  Restore
                </Button>
              }
            />
          ))}
        </List>
      )}
      <FieldSheet key={sheet.key} sheet={sheet} />
    </Card>
  )
}

interface FieldForm {
  label: string
  kind: LogFieldKind
  required: boolean
  min: string
  max: string
}

const typedNumber = (typed: string) => (typed.trim() === '' ? null : readNumberInput(typed))

function FieldSheet({ sheet }: { sheet: SheetState<LogFieldView | 'new'> }) {
  const existing = sheet.target && sheet.target !== 'new' ? sheet.target : null
  const [form, setForm] = useState<FieldForm>(() => ({
    label: existing?.label ?? '',
    kind: existing?.kind ?? 'number',
    required: existing?.required ?? false,
    min: existing?.min === null || existing?.min === undefined ? '' : String(existing.min),
    max: existing?.max === null || existing?.max === undefined ? '' : String(existing.max),
  }))
  const errors = useFormErrors()
  const toast = useToast()
  const changes = useLogFieldChanges()
  const set = (change: Partial<FieldForm>) => setForm((before) => ({ ...before, ...change }))
  const ranged = LOG_KINDS[form.kind].ranged

  const done = (message: string) => {
    toast({ message, tone: 'success' })
    sheet.hide()
  }
  const failed = (error: unknown) => {
    if (!errors.showServerErrors(error)) toast({ message: failureMessage(error), tone: 'danger' })
  }

  function save() {
    const draft = { label: form.label, required: form.required, min: ranged ? typedNumber(form.min) : null, max: ranged ? typedNumber(form.max) : null }
    if (existing) {
      const input = errors.check(logFieldUpdateSchema, draft)
      if (input) changes.update.mutateAsync({ id: existing.id, input }).then(() => done('Field saved.'), failed)
    } else {
      const input = errors.check(logFieldSchema, { ...draft, kind: form.kind })
      if (input) changes.add.mutateAsync(input).then(() => done('Field added. It shows on Today for whoever is on shift.'), failed)
    }
  }

  return (
    <FormSheet
      open={sheet.open}
      onClose={sheet.hide}
      title={existing ? existing.label : 'Add a field'}
      description="Renaming a field or changing its range keeps every value already recorded, shown under the new name."
      submitLabel={existing ? 'Save field' : 'Add field'}
      busy={changes.add.isPending || changes.update.isPending}
      onSubmit={save}
      danger={
        existing ? (
          <Button
            variant="ghost"
            className={styles.dangerText}
            loading={changes.archive.isPending}
            onClick={() =>
              changes.archive.mutateAsync({ id: existing.id, archived: true }).then(
                () => {
                  toast({ message: 'Field archived. Days it was filled in keep their values.' })
                  sheet.hide()
                },
                (error: unknown) => toast({ message: failureMessage(error), tone: 'danger' }),
              )
            }
          >
            Archive field
          </Button>
        ) : undefined
      }
    >
      <div ref={errors.ref} className={formStyles.stack}>
        <Field label="Name" hint="What staff fill in, in a few words." error={errors.error('label')} required>
          <Input
            name="label"
            value={form.label}
            onChange={(event) => {
              errors.clear('label')
              set({ label: event.target.value })
            }}
            maxLength={60}
            autoComplete="off"
            enterKeyHint="next"
            required
            data-autofocus={!existing || undefined}
          />
        </Field>
        <Field
          label="Kind of answer"
          hint={existing ? 'A field keeps its kind, so the values already recorded stay readable. Archive it and add a new one to change it.' : LOG_KINDS[form.kind].description}
          error={errors.error('kind')}
          required
        >
          <Select name="kind" value={form.kind} disabled={existing !== null} onChange={(event) => set({ kind: event.target.value as LogFieldKind })}>
            {LOG_FIELD_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {LOG_KINDS[kind].label}
              </option>
            ))}
          </Select>
        </Field>
        {ranged && (
          <div className={logStyles.rangeFields}>
            <Field label="Lowest" hint="Optional" error={errors.error('min')}>
              <Input
                name="min"
                inputMode="decimal"
                autoComplete="off"
                value={form.min}
                onChange={(event) => {
                  errors.clear('min')
                  set({ min: event.target.value })
                }}
              />
            </Field>
            <Field label="Highest" hint="Optional" error={errors.error('max')}>
              <Input
                name="max"
                inputMode="decimal"
                autoComplete="off"
                value={form.max}
                onChange={(event) => {
                  errors.clear('max')
                  set({ max: event.target.value })
                }}
              />
            </Field>
          </div>
        )}
        <Switch
          label="Required"
          description="Staff cannot clear it once it is filled in, and the day view marks it missing until it is."
          checked={form.required}
          onChange={(required) => set({ required })}
        />
      </div>
    </FormSheet>
  )
}
