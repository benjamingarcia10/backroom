import { useState } from 'react'
import type { AvailabilityDay, AvailabilityResponse } from '../../../shared/api.ts'
import { roleAtLeast, type AvailabilityKind } from '../../../shared/domain.ts'
import { availabilitySchema } from '../../../shared/schemas.ts'
import { parseTimeInput, toTimeInput, weekdayName, weekdaysFrom } from '../../../shared/time.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { failureMessage, useFormErrors } from '../../lib/form.ts'
import { Button, Card, EmptyState, Field, Input, SegmentedControl, Select, Skeleton, useToast } from '../../ui/index.ts'
import { useAvailability, useSaveAvailability, useTeam } from './data.ts'
import styles from './Availability.module.css'

const KINDS: ReadonlyArray<{ value: AvailabilityKind; label: string }> = [
  { value: 'available', label: 'Available' },
  { value: 'unavailable', label: 'Unavailable' },
  { value: 'window', label: 'Set hours' },
]

interface DayForm {
  weekday: number
  kind: AvailabilityKind
  starts: string
  ends: string
}

const USUAL = { starts: '09:00', ends: '17:00' }

function formFor(saved: AvailabilityResponse, weekStart: number): DayForm[] {
  return weekdaysFrom(weekStart).map((weekday) => {
    const day = saved.days.find((entry) => entry.weekday === weekday)
    if (!day) return { weekday, kind: 'available', ...USUAL }
    return {
      weekday,
      kind: day.kind,
      starts: day.starts === null ? USUAL.starts : toTimeInput(day.starts),
      ends: day.ends === null ? USUAL.ends : toTimeInput(day.ends),
    }
  })
}

/** A usual week for one person: each weekday is available, unavailable, or available within set hours. */
export function AvailabilityEditor() {
  const { viewer } = useSession()
  const manages = roleAtLeast(viewer.role, 'manager')
  const team = useTeam(manages)
  const [personId, setPersonId] = useState(viewer.personId)
  const query = useAvailability(personId)
  const people = team.data?.people ?? []
  const name = personId === viewer.personId ? null : (people.find((person) => person.id === personId)?.displayName ?? null)

  return (
    <div className={styles.stack}>
      {manages && people.length > 1 && (
        <div className={styles.who}>
          <Field label="Person" hint="As a manager you can set anyone's week.">
            <Select name="person" value={personId} onChange={(event) => setPersonId(event.target.value)}>
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.displayName}
                  {person.id === viewer.personId ? ' (you)' : ''}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      )}

      {query.isPending ? (
        <Card>
          <div className={styles.loading} aria-busy="true" data-testid="availability-loading">
            {Array.from({ length: 7 }, (_, index) => (
              <Skeleton key={index} height="2.75rem" />
            ))}
          </div>
        </Card>
      ) : query.isError ? (
        <Card>
          <EmptyState title="Availability could not load" action={<Button onClick={() => void query.refetch()}>Try again</Button>}>
            Check your connection, then try again.
          </EmptyState>
        </Card>
      ) : (
        <WeekForm key={personId} saved={query.data} personName={name} />
      )}
    </div>
  )
}

function WeekForm({ saved, personName }: { saved: AvailabilityResponse; personName: string | null }) {
  const { business } = useSession()
  const [days, setDays] = useState(() => formFor(saved, business.weekStart))
  const [dirty, setDirty] = useState(false)
  const errors = useFormErrors()
  const save = useSaveAvailability(saved.personId)
  const toast = useToast()

  function change(index: number, next: Partial<DayForm>) {
    for (const field of Object.keys(next)) errors.clear(`days.${index}.${field}`)
    setDirty(true)
    setDays((current) => current.map((day, at) => (at === index ? { ...day, ...next } : day)))
  }

  function submit(event: React.FormEvent) {
    event.preventDefault()
    const parsed = errors.check(availabilitySchema, {
      days: days.map((day): AvailabilityDay | Record<string, unknown> => ({
        weekday: day.weekday,
        kind: day.kind,
        starts: day.kind === 'window' ? (parseTimeInput(day.starts) ?? undefined) : null,
        ends: day.kind === 'window' ? (parseTimeInput(day.ends) ?? undefined) : null,
      })),
    })
    if (!parsed) return
    save.mutateAsync(parsed.days).then(
      () => {
        setDirty(false)
        toast({ message: personName ? `Availability saved for ${personName}.` : 'Availability saved.', tone: 'success' })
      },
      (error: unknown) => {
        if (!errors.showServerErrors(error)) toast({ message: failureMessage(error), tone: 'danger' })
      },
    )
  }

  return (
    <form onSubmit={submit} noValidate className={styles.stack} aria-label={personName ? `Availability for ${personName}` : 'Your availability'}>
      <Card
        flush
        title={personName ? `${personName}'s usual week` : 'Your usual week'}
        description="Managers see this when they build the schedule. For one-off days away, request time off."
      >
        <ul ref={errors.ref} className={styles.days}>
          {days.map((day, index) => {
            const weekday = weekdayName(day.weekday)
            const overnight = day.kind === 'window' && (parseTimeInput(day.ends) ?? 0) <= (parseTimeInput(day.starts) ?? 0) && day.starts !== day.ends
            return (
              <li key={day.weekday} className={styles.day} data-testid={`day-${day.weekday}`} data-kind={day.kind}>
                <span className={styles.weekday} aria-hidden="true">
                  {weekday}
                </span>
                <div className={styles.choice}>
                  <SegmentedControl label={weekday} options={KINDS} value={day.kind} onChange={(kind) => change(index, { kind })} />
                </div>
                {day.kind === 'window' && (
                  <div className={styles.hours}>
                    <Field label="From" error={errors.error(`days.${index}.starts`)}>
                      <Input type="time" aria-label={`${weekday}, from`} value={day.starts} onChange={(event) => change(index, { starts: event.target.value })} />
                    </Field>
                    <Field label="Until" error={errors.error(`days.${index}.ends`)} hint={overnight ? 'The next morning.' : undefined}>
                      <Input type="time" aria-label={`${weekday}, until`} value={day.ends} onChange={(event) => change(index, { ends: event.target.value })} />
                    </Field>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      </Card>
      <div className={styles.saveBar}>
        <output className={styles.unsaved}>{dirty && !save.isPending ? 'You have changes to save.' : ''}</output>
        <Button type="submit" variant="primary" loading={save.isPending}>
          Save availability
        </Button>
      </div>
    </form>
  )
}
