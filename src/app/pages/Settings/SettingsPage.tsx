import { useState, type ReactNode } from 'react'
import { Route, Routes, useNavigate } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import type {
  BusinessSummary,
  LocationSummary,
  SettingsResponse,
  ShiftTemplateSummary,
  SpecialDaySummary,
} from '../../../shared/api.ts'
import type { ModuleId } from '../../../shared/modules.ts'
import { PAY_PERIOD_LABELS, payPeriodContaining } from '../../../shared/payPeriod.ts'
import {
  businessSchema,
  locationSchema,
  shiftTemplateSchema,
  specialDaySchema,
} from '../../../shared/schemas.ts'
import {
  formatDate,
  formatDateRange,
  formatTimeRange,
  todayIn,
  weekdayName,
  weekdaysFrom,
  weekdaysSummary,
  type IsoDate,
} from '../../../shared/time.ts'
import { api } from '../../lib/api.ts'
import { bootstrapQuery } from '../../lib/bootstrap.ts'
import { failureMessage, useFormErrors, type FormErrors } from '../../lib/form.ts'
import { useSheet, type SheetState } from '../../lib/useSheet.ts'
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  Field,
  FormSheet,
  Input,
  List,
  ListRow,
  PageHeader,
  Select,
  Skeleton,
  Switch,
  useToast,
} from '../../ui/index.ts'
import { CalendarCard } from './Calendar.tsx'
import { ChecklistsCard } from './Checklists.tsx'
import { LogFieldsCard } from './LogFields.tsx'
import { BusinessFields } from './forms/BusinessFields.tsx'
import {
  locationForm,
  newLocationForm,
  newShiftTemplateForm,
  newSpecialDayForm,
  shiftTemplateForm,
  specialDayForm,
  toLocationInput,
  toShiftTemplateInput,
  toSpecialDayInput,
  type BusinessForm,
} from './forms/drafts.ts'
import formStyles from './forms/forms.module.css'
import { LocationFields } from './forms/LocationFields.tsx'
import { ModuleSwitches } from './forms/ModuleSwitches.tsx'
import NotFoundPage from '../NotFoundPage.tsx'
import ImportPage from './Import.tsx'
import { PayPeriodFields } from './forms/PayPeriodFields.tsx'
import { ShiftTemplateFields } from './forms/ShiftTemplateFields.tsx'
import styles from './SettingsPage.module.css'

const settingsKey = ['settings'] as const

/** Saves one settings form, refreshes everything that shows the result, and reports the outcome. */
function useSave(options: { errors?: FormErrors; saved: string; onDone: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  return useMutation({
    mutationFn: (request: { path: string; method: 'POST' | 'PUT' | 'DELETE'; body?: unknown }) =>
      api(`/settings${request.path}`, { method: request.method, body: request.body }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: settingsKey }),
        queryClient.invalidateQueries({ queryKey: bootstrapQuery.queryKey }),
        queryClient.invalidateQueries({ queryKey: ['workplace'] }),
      ])
      toast({ message: options.saved, tone: 'success' })
      options.onDone()
    },
    onError: (error) => {
      if (!options.errors?.showServerErrors(error)) toast({ message: failureMessage(error), tone: 'danger' })
    },
  })
}

function businessForm(business: BusinessSummary): BusinessForm {
  return {
    name: business.name,
    timeZone: business.timeZone,
    weekStart: business.weekStart,
    payPeriod: business.payPeriod,
    payPeriodAnchor: business.payPeriodAnchor ?? '',
  }
}

function hoursSummary(location: LocationSummary, weekStart: number): string {
  if (location.hours.length === 0) return 'No opening hours set'
  const week = weekdaysFrom(weekStart)
  const open = week.filter((weekday) => location.hours.some((day) => day.weekday === weekday))
  const first = location.hours.find((day) => day.weekday === open[0])
  const same = location.hours.every((day) => day.opens === first?.opens && day.closes === first.closes)
  const firstDay = open[0] ?? 0
  const lastDay = open.at(-1) ?? 0
  const unbroken = week.indexOf(lastDay) - week.indexOf(firstDay) === open.length - 1
  const days =
    open.length === 1
      ? weekdayName(firstDay)
      : unbroken
        ? `${weekdayName(firstDay, 'short')} to ${weekdayName(lastDay, 'short')}`
        : `${open.length} days a week`
  return same && first ? `${days} · ${formatTimeRange(first.opens, first.closes)}` : `${days} · hours vary`
}

export default function SettingsPage() {
  return (
    <Routes>
      <Route index element={<SettingsHome />} />
      <Route path="import" element={<ImportPage />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  )
}

function SettingsHome() {
  const navigate = useNavigate()
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: settingsKey,
    queryFn: () => api<SettingsResponse>('/settings'),
  })
  const business = useSheet<'business' | 'pay'>()
  const location = useSheet<LocationSummary | 'new'>()
  const shift = useSheet<ShiftTemplateSummary | 'new'>()
  const day = useSheet<SpecialDaySummary | 'new'>()

  if (isPending) {
    return (
      <>
        <PageHeader title="Settings" description="How the app works for this business." />
        <div className={styles.stack} aria-busy="true">
          <Skeleton height="9rem" />
          <Skeleton height="9rem" />
        </div>
      </>
    )
  }
  if (isError) {
    return (
      <>
        <PageHeader title="Settings" description="How the app works for this business." />
        <Card>
          <EmptyState title="Settings could not load" action={<Button onClick={() => void refetch()}>Try again</Button>}>
            Check your connection, then try again.
          </EmptyState>
        </Card>
      </>
    )
  }

  const today = todayIn(data.business.timeZone)
  const active = data.locations.filter((entry) => !entry.archived)
  const locationName = (id: string | null) =>
    id === null ? 'Every location' : (data.locations.find((entry) => entry.id === id)?.name ?? 'A removed location')
  const period = payPeriodContaining(today, data.business)

  return (
    <>
      <PageHeader title="Settings" description="How the app works for this business." />
      <div className={styles.stack}>
        <Card title="Business" actions={<EditButton onClick={() => business.show('business')} label="Edit business" />}>
          <dl className={styles.facts}>
            <Fact term="Name">{data.business.name}</Fact>
            <Fact term="Time zone">{data.business.timeZone.replaceAll('_', ' ')}</Fact>
            <Fact term="Week starts on">{weekdayName(data.business.weekStart)}</Fact>
          </dl>
        </Card>

        <Card title="Pay period" actions={<EditButton onClick={() => business.show('pay')} label="Edit pay period" />}>
          <dl className={styles.facts}>
            <Fact term="Paid">{PAY_PERIOD_LABELS[data.business.payPeriod]}</Fact>
            <Fact term="Current period">{formatDateRange(period, 'short')}</Fact>
          </dl>
        </Card>

        <Card
          flush
          title="Locations"
          description="Where the team works and when each place is open."
          actions={<AddButton onClick={() => location.show('new')} label="Add location" />}
          className={styles.listCard}
        >
          <List label="Locations">
            {data.locations.map((entry) => (
              <ListRow
                key={entry.id}
                title={entry.name}
                detail={entry.archived ? 'Archived. Open it to bring it back.' : hoursSummary(entry, data.business.weekStart)}
                trailing={entry.archived ? <Badge>Archived</Badge> : undefined}
                onClick={() => location.show(entry)}
              />
            ))}
          </List>
        </Card>

        <Card
          flush
          title="Shifts"
          description="Named shifts that managers drop onto the schedule."
          actions={<AddButton onClick={() => shift.show('new')} label="Add shift" />}
          className={styles.listCard}
        >
          {data.shiftTemplates.length === 0 ? (
            <EmptyState title="No shifts yet">Add the shifts you schedule most, such as Opening or Closing.</EmptyState>
          ) : (
            <List label="Shifts">
              {data.shiftTemplates.map((entry) => (
                <ListRow
                  key={entry.id}
                  title={entry.name}
                  detail={[active.length > 1 ? locationName(entry.locationId) : undefined, weekdaysSummary(entry.weekdays, data.business.weekStart)]
                    .filter(Boolean)
                    .join(' · ')}
                  trailing={formatTimeRange(entry.starts, entry.ends)}
                  onClick={() => shift.show(entry)}
                />
              ))}
            </List>
          )}
        </Card>

        <Card
          flush
          title="Special days"
          description="Dates with their own hours, or a closure."
          actions={<AddButton onClick={() => day.show('new')} label="Add special day" />}
          className={styles.listCard}
        >
          {data.specialDays.length === 0 ? (
            <EmptyState title="No special days">Add a holiday closure or a day with shorter hours.</EmptyState>
          ) : (
            <List label="Special days">
              {data.specialDays.map((entry) => (
                <ListRow
                  key={entry.id}
                  title={entry.label}
                  detail={`${formatDate(entry.date, 'dated')}${active.length > 1 ? ` · ${locationName(entry.locationId)}` : ''}`}
                  trailing={
                    entry.opens === null || entry.closes === null ? (
                      <Badge tone="warning">Closed</Badge>
                    ) : (
                      formatTimeRange(entry.opens, entry.closes)
                    )
                  }
                  onClick={() => day.show(entry)}
                />
              ))}
            </List>
          )}
        </Card>

        {data.business.modules.includes('tasks') && <ChecklistsCard locations={active} weekStart={data.business.weekStart} />}
        {data.business.modules.includes('shift_log') && <LogFieldsCard />}

        <CalendarCard sync={data.business.modules.includes('calendar_sync')} />

        {data.business.modules.includes('schedule') && (
          <Card
            title="Schedule history"
            description="Bring past shifts in from a spreadsheet saved as CSV, so hours and the schedule start complete."
            actions={
              <Button variant="secondary" onClick={() => navigate('/settings/import')}>
                Import from a spreadsheet
              </Button>
            }
          />
        )}

        <Card title="Features" description="Switch off what you do not use. It disappears for everyone until you turn it back on.">
          <Modules modules={data.business.modules} />
        </Card>
      </div>

      <BusinessSheet key={`business-${business.key}`} sheet={business} business={data.business} today={today} />
      <LocationSheet
        key={`location-${location.key}`}
        sheet={location}
        weekStart={data.business.weekStart}
        canArchive={active.length > 1}
      />
      <ShiftSheet key={`shift-${shift.key}`} sheet={shift} locations={active} weekStart={data.business.weekStart} />
      <SpecialDaySheet key={`day-${day.key}`} sheet={day} locations={active} today={today} />
    </>
  )
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className={styles.fact}>
      <dt>{term}</dt>
      <dd>{children}</dd>
    </div>
  )
}

function EditButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <Button size="sm" onClick={onClick} aria-label={label}>
      Edit
    </Button>
  )
}

function AddButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <Button size="sm" icon={<Plus aria-hidden="true" />} onClick={onClick} aria-label={label}>
      Add
    </Button>
  )
}

function Modules({ modules }: { modules: ModuleId[] }) {
  // The switch moves at once, and falls back to the saved value if the save fails.
  const [pending, setPending] = useState<ModuleId[] | null>(null)
  const save = useSave({ saved: 'Features updated.', onDone: () => setPending(null) })
  return (
    <ModuleSwitches
      modules={pending ?? modules}
      disabled={save.isPending}
      onChange={(next) => {
        setPending(next)
        save.mutate({ path: '/modules', method: 'PUT', body: { modules: next } }, { onError: () => setPending(null) })
      }}
    />
  )
}

function BusinessSheet({
  sheet,
  business,
  today,
}: {
  sheet: SheetState<'business' | 'pay'>
  business: BusinessSummary
  today: IsoDate
}) {
  const [form, setForm] = useState(() => businessForm(business))
  const errors = useFormErrors()
  const save = useSave({ errors, saved: 'Saved.', onDone: sheet.hide })
  const pay = sheet.target === 'pay'

  return (
    <FormSheet
      open={sheet.open}
      onClose={sheet.hide}
      title={pay ? 'Pay period' : 'Business'}
      description={pay ? 'Hours are added up for each pay period.' : undefined}
      submitLabel="Save changes"
      busy={save.isPending}
      onSubmit={() => {
        const body = errors.check(businessSchema, form)
        if (body) save.mutate({ path: '/business', method: 'PUT', body })
      }}
    >
      <div ref={errors.ref}>
        {pay ? (
          <PayPeriodFields form={form} onChange={setForm} errors={errors} today={today} />
        ) : (
          <BusinessFields form={form} onChange={setForm} errors={errors} focusFirst />
        )}
      </div>
    </FormSheet>
  )
}

function LocationSheet({
  sheet,
  weekStart,
  canArchive,
}: {
  sheet: SheetState<LocationSummary | 'new'>
  weekStart: number
  canArchive: boolean
}) {
  const existing = sheet.target === 'new' ? null : sheet.target
  const [form, setForm] = useState(() => (existing ? locationForm(existing) : newLocationForm()))
  const errors = useFormErrors()
  const save = useSave({ errors, saved: existing?.archived ? 'Location restored.' : 'Saved.', onDone: sheet.hide })
  const archive = useSave({ saved: 'Location archived.', onDone: sheet.hide })
  const [confirming, setConfirming] = useState(false)

  return (
    <>
      <FormSheet
        open={sheet.open}
        onClose={sheet.hide}
        title={existing ? existing.name : 'Add a location'}
        submitLabel={existing?.archived ? 'Restore location' : existing ? 'Save changes' : 'Add location'}
        busy={save.isPending}
        onSubmit={() => {
          const body = errors.check(locationSchema, toLocationInput(form))
          if (!body) return
          save.mutate(
            existing ? { path: `/locations/${existing.id}`, method: 'PUT', body } : { path: '/locations', method: 'POST', body },
          )
        }}
        danger={
          existing && !existing.archived && canArchive ? (
            <Button variant="ghost" className={styles.dangerText} onClick={() => setConfirming(true)}>
              Archive location
            </Button>
          ) : undefined
        }
      >
        <div ref={errors.ref}>
          <LocationFields form={form} onChange={setForm} errors={errors} weekStart={weekStart} focusFirst={!existing} />
        </div>
      </FormSheet>
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={`Archive ${existing?.name}?`}
        footer={
          <>
            <Button data-autofocus onClick={() => setConfirming(false)}>
              Keep location
            </Button>
            <Button
              variant="danger"
              loading={archive.isPending}
              onClick={() =>
                existing && archive.mutate({ path: `/locations/${existing.id}`, method: 'DELETE' }, { onSettled: () => setConfirming(false) })
              }
            >
              Archive
            </Button>
          </>
        }
      >
        <p>It leaves the schedule and the lists people choose from. Its past shifts and hours are kept, and you can restore it here.</p>
      </Dialog>
    </>
  )
}

function ShiftSheet({
  sheet,
  locations,
  weekStart,
}: {
  sheet: SheetState<ShiftTemplateSummary | 'new'>
  locations: LocationSummary[]
  weekStart: number
}) {
  const existing = sheet.target === 'new' ? null : sheet.target
  const [form, setForm] = useState(() => (existing ? shiftTemplateForm(existing) : newShiftTemplateForm()))
  const errors = useFormErrors()
  const save = useSave({ errors, saved: 'Saved.', onDone: sheet.hide })
  const remove = useSave({ saved: 'Shift removed.', onDone: sheet.hide })
  const [confirming, setConfirming] = useState(false)

  return (
    <>
      <FormSheet
        open={sheet.open}
        onClose={sheet.hide}
        title={existing ? existing.name : 'Add a shift'}
        submitLabel={existing ? 'Save changes' : 'Add shift'}
        busy={save.isPending}
        onSubmit={() => {
          const body = errors.check(shiftTemplateSchema, toShiftTemplateInput(form))
          if (!body) return
          save.mutate(
            existing
              ? { path: `/shift-templates/${existing.id}`, method: 'PUT', body }
              : { path: '/shift-templates', method: 'POST', body },
          )
        }}
        danger={
          existing ? (
            <Button variant="ghost" className={styles.dangerText} onClick={() => setConfirming(true)}>
              Remove shift
            </Button>
          ) : undefined
        }
      >
        <div ref={errors.ref}>
          <ShiftTemplateFields
            form={form}
            onChange={setForm}
            errors={errors}
            weekStart={weekStart}
            locations={locations}
            focusFirst={!existing}
          />
        </div>
      </FormSheet>
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={`Remove ${existing?.name}?`}
        footer={
          <>
            <Button data-autofocus onClick={() => setConfirming(false)}>
              Keep shift
            </Button>
            <Button
              variant="danger"
              loading={remove.isPending}
              onClick={() =>
                existing && remove.mutate({ path: `/shift-templates/${existing.id}`, method: 'DELETE' }, { onSettled: () => setConfirming(false) })
              }
            >
              Remove
            </Button>
          </>
        }
      >
        <p>It is no longer offered when you add a shift. Shifts already on the schedule keep their times.</p>
      </Dialog>
    </>
  )
}

function SpecialDaySheet({
  sheet,
  locations,
  today,
}: {
  sheet: SheetState<SpecialDaySummary | 'new'>
  locations: LocationSummary[]
  today: IsoDate
}) {
  const existing = sheet.target === 'new' ? null : sheet.target
  const [form, setForm] = useState(() => (existing ? specialDayForm(existing) : newSpecialDayForm(today)))
  const errors = useFormErrors()
  const save = useSave({ errors, saved: 'Saved.', onDone: sheet.hide })
  const remove = useSave({ saved: 'Special day removed.', onDone: sheet.hide })
  const [confirming, setConfirming] = useState(false)
  const set = <Key extends keyof typeof form>(key: Key, value: (typeof form)[Key]) => {
    errors.clear(key)
    setForm({ ...form, [key]: value })
  }

  return (
    <>
      <FormSheet
        open={sheet.open}
        onClose={sheet.hide}
        title={existing ? existing.label : 'Add a special day'}
        submitLabel={existing ? 'Save changes' : 'Add special day'}
        busy={save.isPending}
        onSubmit={() => {
          const body = errors.check(specialDaySchema, toSpecialDayInput(form))
          if (!body) return
          save.mutate(
            existing ? { path: `/special-days/${existing.id}`, method: 'PUT', body } : { path: '/special-days', method: 'POST', body },
          )
        }}
        danger={
          existing ? (
            <Button variant="ghost" className={styles.dangerText} onClick={() => setConfirming(true)}>
              Remove special day
            </Button>
          ) : undefined
        }
      >
        <div ref={errors.ref} className={formStyles.stack}>
          <Field label="What is the day?" hint="Such as Holiday hours or Closed for inventory." error={errors.error('label')} required>
            <Input
              name="label"
              value={form.label}
              onChange={(event) => set('label', event.target.value)}
              autoComplete="off"
              maxLength={60}
              required
              data-autofocus={!existing || undefined}
            />
          </Field>
          <Field label="Date" error={errors.error('date')} required>
            <Input type="date" name="date" value={form.date} onChange={(event) => set('date', event.target.value)} required />
          </Field>
          {locations.length > 1 && (
            <Field label="Location" error={errors.error('locationId')}>
              <Select name="locationId" value={form.locationId} onChange={(event) => set('locationId', event.target.value)}>
                <option value="">Every location</option>
                {locations.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Switch checked={form.closed} onChange={(closed) => set('closed', closed)} label="Closed all day" name="closed" />
          {!form.closed && (
            <div className={formStyles.pair}>
              <Field label="Opens" error={errors.error('opens')} required>
                <Input type="time" name="opens" value={form.opens} onChange={(event) => set('opens', event.target.value)} required />
              </Field>
              <Field label="Closes" error={errors.error('closes')} required>
                <Input type="time" name="closes" value={form.closes} onChange={(event) => set('closes', event.target.value)} required />
              </Field>
            </div>
          )}
        </div>
      </FormSheet>
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={`Remove ${existing?.label}?`}
        footer={
          <>
            <Button data-autofocus onClick={() => setConfirming(false)}>
              Keep special day
            </Button>
            <Button
              variant="danger"
              loading={remove.isPending}
              onClick={() =>
                existing && remove.mutate({ path: `/special-days/${existing.id}`, method: 'DELETE' }, { onSettled: () => setConfirming(false) })
              }
            >
              Remove
            </Button>
          </>
        }
      >
        <p>The day goes back to the usual opening hours. Shifts already on that day stay on the schedule.</p>
      </Dialog>
    </>
  )
}
