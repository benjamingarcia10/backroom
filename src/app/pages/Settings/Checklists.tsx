import { useState, type KeyboardEvent } from 'react'
import { ListChecks, Plus, X } from 'lucide-react'
import type { ChecklistTemplateView, LocationSummary } from '../../../shared/api.ts'
import { checklistTemplateSchema } from '../../../shared/schemas.ts'
import { weekdayName, weekdaysFrom } from '../../../shared/time.ts'
import { failureMessage, useFormErrors } from '../../lib/form.ts'
import { useSheet, type SheetState } from '../../lib/useSheet.ts'
import { Button, Card, Dialog, EmptyState, Field, FormSheet, IconButton, Input, List, ListRow, ReorderList, Select, Skeleton, useToast } from '../../ui/index.ts'
import { useTemplateChanges, useTemplates } from '../Today/data.ts'
import { newKey } from './forms/drafts.ts'
import formStyles from './forms/forms.module.css'
import { WeekdayPicker } from './forms/WeekdayPicker.tsx'
import styles from './SettingsPage.module.css'

interface Step {
  key: string
  label: string
}

interface TemplateForm {
  name: string
  locationId: string
  weekdays: number[]
  steps: Step[]
}

/** "Every day", "Mon to Fri", or the days by name, in the business's week order. */
export function weekdaysSummary(weekdays: number[], weekStart: number): string {
  if (weekdays.length === 7) return 'Every day'
  const order = weekdaysFrom(weekStart).filter((day) => weekdays.includes(day))
  const first = order[0] ?? 0
  const last = order.at(-1) ?? 0
  const week = weekdaysFrom(weekStart)
  const unbroken = order.length > 2 && week.indexOf(last) - week.indexOf(first) === order.length - 1
  if (unbroken) return `${weekdayName(first, 'short')} to ${weekdayName(last, 'short')}`
  return order.map((day) => weekdayName(day, 'short')).join(', ')
}

export interface ChecklistsCardProps {
  locations: LocationSummary[]
  weekStart: number
}

/** The business's checklists, in Settings. Each opens an editor for its name, days and steps. */
export function ChecklistsCard({ locations, weekStart }: ChecklistsCardProps) {
  const templates = useTemplates()
  const sheet = useSheet<ChecklistTemplateView | 'new'>()
  const several = locations.length > 1
  const placeName = (id: string) => locations.find((entry) => entry.id === id)?.name ?? 'An archived location'

  return (
    <Card
      flush
      id="checklists"
      title="Checklists"
      description="Opening, closing and any other list the team works through. Each day gets a fresh copy."
      actions={
        <Button size="sm" icon={<Plus aria-hidden="true" />} onClick={() => sheet.show('new')} aria-label="Add checklist">
          Add
        </Button>
      }
      className={styles.listCard}
    >
      {templates.isPending ? (
        <div className={styles.loadingRow} aria-busy="true">
          <Skeleton height="2.5rem" />
        </div>
      ) : templates.isError ? (
        <EmptyState title="Checklists could not load" action={<Button onClick={() => void templates.refetch()}>Try again</Button>}>
          Check your connection, then try again.
        </EmptyState>
      ) : templates.data.templates.length === 0 ? (
        <EmptyState icon={<ListChecks />} title="No checklists yet">
          Add the steps your team works through when they open or close.
        </EmptyState>
      ) : (
        <List label="Checklists">
          {templates.data.templates.map((template) => (
            <ListRow
              key={template.id}
              title={template.name}
              detail={[
                several ? placeName(template.locationId) : undefined,
                weekdaysSummary(template.weekdays, weekStart),
                template.items.length === 0 ? 'No steps yet' : `${template.items.length} ${template.items.length === 1 ? 'step' : 'steps'}`,
              ]
                .filter(Boolean)
                .join(' · ')}
              onClick={() => sheet.show(template)}
            />
          ))}
        </List>
      )}
      <TemplateSheet key={sheet.key} sheet={sheet} locations={locations} weekStart={weekStart} />
    </Card>
  )
}

function formFor(target: ChecklistTemplateView | 'new' | null, locations: LocationSummary[]): TemplateForm {
  if (target && target !== 'new') {
    return {
      name: target.name,
      locationId: target.locationId,
      weekdays: target.weekdays,
      steps: target.items.map((item) => ({ key: item.id, label: item.label })),
    }
  }
  return { name: '', locationId: locations[0]?.id ?? '', weekdays: [0, 1, 2, 3, 4, 5, 6], steps: [] }
}

/** Enter in a step must not save the whole checklist half-written. */
const holdEnter = (event: KeyboardEvent<HTMLInputElement>) => {
  if (event.key === 'Enter') event.preventDefault()
}

function TemplateSheet({ sheet, locations, weekStart }: { sheet: SheetState<ChecklistTemplateView | 'new'>; locations: LocationSummary[]; weekStart: number }) {
  const existing = sheet.target && sheet.target !== 'new' ? sheet.target : null
  const [form, setForm] = useState(() => formFor(sheet.target, locations))
  const [draft, setDraft] = useState('')
  const [confirming, setConfirming] = useState(false)
  const errors = useFormErrors()
  const toast = useToast()
  const changes = useTemplateChanges()
  const set = (change: Partial<TemplateForm>) => setForm((before) => ({ ...before, ...change }))

  function addStep() {
    const label = draft.trim()
    if (!label) return
    errors.clear('items')
    set({ steps: [...form.steps, { key: newKey(), label }] })
    setDraft('')
  }

  function save() {
    const input = errors.check(checklistTemplateSchema, {
      name: form.name,
      locationId: form.locationId,
      weekdays: form.weekdays,
      items: [...form.steps.map((step) => ({ label: step.label })), ...(draft.trim() ? [{ label: draft }] : [])],
    })
    if (!input) return
    changes.save.mutateAsync({ id: existing?.id ?? null, input }).then(
      () => {
        toast({ message: existing ? 'Checklist saved.' : 'Checklist added.', tone: 'success' })
        sheet.hide()
      },
      (error: unknown) => {
        if (!errors.showServerErrors(error)) toast({ message: failureMessage(error), tone: 'danger' })
      },
    )
  }

  function remove(id: string) {
    changes.remove.mutateAsync(id).then(
      () => {
        setConfirming(false)
        toast({ message: 'Checklist removed. Days it already ran keep their copy.' })
        sheet.hide()
      },
      (error: unknown) => {
        setConfirming(false)
        toast({ message: failureMessage(error), tone: 'danger' })
      },
    )
  }

  return (
    <>
      <FormSheet
        open={sheet.open}
        onClose={sheet.hide}
        title={existing ? existing.name : 'Add a checklist'}
        description="A day that already has its checklist keeps the steps it started with. Changes apply from the next one."
        submitLabel={existing ? 'Save checklist' : 'Add checklist'}
        busy={changes.save.isPending}
        onSubmit={save}
        danger={
          existing ? (
            <Button variant="ghost" className={styles.dangerText} onClick={() => setConfirming(true)}>
              Remove checklist
            </Button>
          ) : undefined
        }
      >
        <div ref={errors.ref} className={formStyles.stack}>
          <Field label="Name" hint="Such as Opening or Closing." error={errors.error('name')} required>
            <Input
              name="name"
              value={form.name}
              onChange={(event) => {
                errors.clear('name')
                set({ name: event.target.value })
              }}
              maxLength={40}
              autoComplete="off"
              enterKeyHint="next"
              required
              data-autofocus={!existing || undefined}
            />
          </Field>
          {locations.length > 1 && (
            <Field label="Location" error={errors.error('locationId')} required>
              <Select name="locationId" value={form.locationId} onChange={(event) => set({ locationId: event.target.value })}>
                {locations.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <WeekdayPicker
            legend="Runs on"
            value={form.weekdays}
            onChange={(weekdays) => {
              errors.clear('weekdays')
              set({ weekdays })
            }}
            weekStart={weekStart}
            error={errors.error('weekdays')}
          />
          <fieldset className={formStyles.group}>
            <legend className={formStyles.legend}>Steps, in order</legend>
            {form.steps.length > 0 ? (
              <ReorderList
                label="Steps"
                items={form.steps}
                getKey={(step) => step.key}
                getName={(step, index) => step.label.trim() || `Step ${index + 1}`}
                onReorder={(steps) => set({ steps })}
                renderItem={(step, index) => (
                  <div className={styles.step}>
                    <Input
                      aria-label={`Step ${index + 1}`}
                      aria-invalid={errors.error(`items.${index}.label`) ? true : undefined}
                      value={step.label}
                      maxLength={120}
                      autoComplete="off"
                      onKeyDown={holdEnter}
                      onChange={(event) => {
                        errors.clear(`items.${index}.label`)
                        set({ steps: form.steps.map((other) => (other.key === step.key ? { ...other, label: event.target.value } : other)) })
                      }}
                    />
                    <IconButton label={`Remove step ${index + 1}`} size="sm" onClick={() => set({ steps: form.steps.filter((other) => other.key !== step.key) })}>
                      <X aria-hidden="true" />
                    </IconButton>
                  </div>
                )}
              />
            ) : (
              <p className={formStyles.note}>No steps yet. A checklist with no steps does not show up on Today.</p>
            )}
            {Object.entries(errors.errors)
              .filter(([path]) => path.startsWith('items'))
              .slice(0, 1)
              .map(([path, message]) => (
                <p key={path} className={formStyles.error} role="alert">
                  {message}
                </p>
              ))}
            <div className={styles.addStep}>
              <Input
                aria-label="New step"
                placeholder="Add a step"
                value={draft}
                maxLength={120}
                autoComplete="off"
                enterKeyHint="enter"
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  addStep()
                }}
              />
              <Button icon={<Plus aria-hidden="true" />} onClick={addStep}>
                Add step
              </Button>
            </div>
          </fieldset>
        </div>
      </FormSheet>
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={`Remove ${existing?.name}?`}
        footer={
          <>
            <Button data-autofocus onClick={() => setConfirming(false)}>
              Keep checklist
            </Button>
            <Button variant="danger" loading={changes.remove.isPending} onClick={() => existing && remove(existing.id)}>
              Remove
            </Button>
          </>
        }
      >
        <p>It stops appearing on new days. Days it already ran keep their copy and what was ticked.</p>
      </Dialog>
    </>
  )
}
