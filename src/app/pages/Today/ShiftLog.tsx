import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Clock, KeyRound, NotebookPen, TriangleAlert, WifiOff, X } from 'lucide-react'
import { Link } from 'react-router'
import type { LogEntryView, LogFieldView, LogPlace } from '../../../shared/api.ts'
import { roleAtLeast } from '../../../shared/domain.ts'
import { parseLogValue, readNumberInput, type LogValue } from '../../../shared/log.ts'
import { formatTimeRange } from '../../../shared/time.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { askForPin, stillActing, useActing } from '../../lib/pinGate.ts'
import { Button, Card, EmptyState, Field, IconButton, Input, SegmentedControl, Textarea } from '../../ui/index.ts'
import { useEntrySync, useLogToday } from '../Log/data.ts'
import { phaseOf, sameValue, shownTimes, shownValue, unsavedTimes, type LogSlot, type Phase } from '../Log/entrySync.ts'
import { formatClock, formatLogValue, rangeHint } from '../Log/format.ts'
import styles from '../Log/Log.module.css'

/**
 * The shift log on Today: one card per place the person works that day, with
 * the business's fields to fill in. It renders nothing while the module is
 * off or the person has no shift. On a shared device it is the log of whoever entered their PIN, and a new person
 * gets a fresh card, so nothing typed by the last one shows.
 */
export function ShiftLog() {
  const { business, viewer, device } = useSession()
  const acting = useActing()
  const enabled = business.modules.includes('shift_log')
  const personId = device ? (acting?.personId ?? null) : viewer.personId

  if (!enabled) return null
  if (personId === null) {
    return (
      <Card title="Shift log">
        <EmptyState
          icon={<KeyRound />}
          title="Fill in your shift log"
          action={
            <Button variant="secondary" onClick={() => void askForPin()}>
              Enter your PIN
            </Button>
          }
        >
          Your log for today opens once you enter your PIN.
        </EmptyState>
      </Card>
    )
  }
  return <PersonLog key={personId} personId={personId} />
}

function PersonLog({ personId }: { personId: string }) {
  const { viewer } = useSession()
  const log = useLogToday(personId, true)

  if (log.isPending) return null
  if (log.isError) {
    return (
      <Card title="Shift log">
        <EmptyState title="The shift log could not load" action={<Button onClick={() => void log.refetch()}>Try again</Button>}>
          Check your connection, then try again.
        </EmptyState>
      </Card>
    )
  }
  const { places, fields, date } = log.data
  if (places.length === 0) return null
  if (fields.length === 0) {
    if (!roleAtLeast(viewer.role, 'manager')) return null
    return (
      <Card title="Shift log">
        <EmptyState icon={<NotebookPen />} title="No log fields yet">
          Choose what staff record on each shift in <Link to="/log/fields">Shift log fields</Link>.
        </EmptyState>
      </Card>
    )
  }
  return places.map((place) => (
    <LogCard
      key={place.locationId}
      personId={personId}
      place={place}
      fields={fields}
      date={date}
      entries={log.data.entries}
      several={places.length > 1}
    />
  ))
}

interface LogCardProps {
  personId: string
  place: LogPlace
  fields: LogFieldView[]
  entries: LogEntryView[]
  date: string
  several: boolean
}

function LogCard({ personId, place, fields, entries, date, several }: LogCardProps) {
  const { business } = useSession()
  const [status, setStatus] = useState('')
  const title = several ? `Shift log, ${place.name}` : 'Shift log'
  const entryFor = (field: LogFieldView) => entries.find((entry) => entry.fieldId === field.id && entry.locationId === place.locationId)

  return (
    <Card
      title={title}
      aria-label={title}
      data-testid="shift-log"
      description={place.shifts.map((shift) => formatTimeRange(shift.starts, shift.ends)).join(', ')}
    >
      {!place.canWrite && <p className={styles.readOnly}>Your shift has ended, so this log is read-only now. A manager can still correct it.</p>}
      <div className={styles.fields}>
        {fields.map((field) => {
          const entry = entryFor(field)
          if (!place.canWrite) {
            return (
              <div key={field.id} className={styles.readRow}>
                <span className={styles.readLabel}>{field.label}</span>
                <span className={styles.readValue}>{entry ? formatLogValue(entry.value, business.timeZone) : 'Not filled in'}</span>
              </div>
            )
          }
          const props: FieldControlProps = {
            field,
            value: entry?.value ?? null,
            slot: { personId, fieldId: field.id, locationId: place.locationId, date },
            onSaved: setStatus,
          }
          return <FieldControl key={field.id} {...props} />
        })}
      </div>
      <p className={styles.status} aria-live="polite" data-testid="log-status">
        {status}
      </p>
    </Card>
  )
}

interface FieldControlProps {
  field: LogFieldView
  value: LogValue | null
  slot: LogSlot
  onSaved: (message: string) => void
}

function FieldControl(props: FieldControlProps) {
  switch (props.field.kind) {
    case 'number':
    case 'text':
      return <TypedField {...props} />
    case 'yes_no':
      return <YesNoField {...props} />
    case 'times':
      return <TimesField {...props} />
  }
}

/**
 * What a field shows and does about saving. What the person asked for and the Worker has not accepted lives in the
 * page's record (see `entrySync.ts`), so leaving Today and coming back shows the same truth. A change counts as
 * saved only once the Worker accepted it. A refusal shows its reason beside the field. Any other failure stays on
 * screen with a way to send it again, and while the browser is offline the change waits and the field says so.
 */
function useSaver({ field, slot, value, onSaved }: FieldControlProps) {
  const { business } = useSession()
  const { sync, state } = useEntrySync(slot)
  const [error, setError] = useState<string | undefined>()
  const lastMessage = useRef(`Saved ${field.label}.`)
  const wasBusy = useRef(false)
  const phase = phaseOf(state)

  // A line from an earlier save must not stay up beside one that is not finished or not saved.
  useEffect(() => {
    if (phase !== null) {
      wasBusy.current = true
      onSaved('')
    } else if (wasBusy.current) {
      wasBusy.current = false
      if (!state.refusal) onSaved(lastMessage.current)
    }
  })

  /** The person finished with a value: leaving a field, choosing an answer. */
  function commit(raw: unknown) {
    const parsed = parseLogValue(field, raw)
    if (!parsed.ok) {
      setError(parsed.message)
      return
    }
    setError(undefined)
    // The same refused value is not sent again until it is changed.
    if (state.refusal && sameValue(parsed.value, state.refusal.value)) return
    lastMessage.current = parsed.value === null ? `Cleared ${field.label}.` : `Saved ${field.label}.`
    sync.set(slot, parsed.value, value)
  }

  /** Called as the person types: text that is back to what the Worker holds has nothing left to save. */
  function revert(raw: unknown) {
    const parsed = parseLogValue(field, raw)
    if (parsed.ok) sync.revert(slot, parsed.value, value)
  }

  function remove(instant: string) {
    lastMessage.current = `Saved ${field.label}.`
    sync.remove(slot, instant)
  }

  function tap() {
    setError(undefined)
    const at = new Date().toISOString()
    lastMessage.current = `Added ${formatClock(at, business.timeZone)} to ${field.label}.`
    sync.add(slot, at)
  }

  const notice = <SaveState label={field.label} phase={phase} unsaved={unsavedTimes(state)} onRetry={() => sync.retry(slot)} />
  return { state, shown: shownValue(state, value), commit, revert, remove, tap, error, setError, notice }
}

/** True once `active` has held for `ms`, so a quick save never flashes a message. */
function useAfter(active: boolean, ms: number) {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!active) return
    const timer = setTimeout(() => setDone(true), ms)
    return () => {
      clearTimeout(timer)
      setDone(false)
    }
  }, [active, ms])
  return active && done
}

/**
 * A lasting message beside the field, not a toast: a change that is not saved must not look saved. The icon and
 * the words carry the meaning, not colour. Saving is shown only when it is slow, and quietly.
 */
function SaveState({ label, phase, unsaved, onRetry }: { label: string; phase: Phase; unsaved: number; onRetry: () => void }) {
  const slow = useAfter(phase === 'saving', 400)
  return (
    <output className={styles.notSaved} data-phase={phase ?? undefined} data-testid="log-save-state">
      {phase === 'failed' && (
        <>
          <TriangleAlert aria-hidden="true" />
          <span>{unsaved > 1 ? `${unsaved} times are not saved.` : 'Not saved.'} Check your connection, then try again.</span>
          <Button variant="secondary" className={styles.retry} onClick={onRetry} aria-label={`Try saving ${label} again`}>
            Try again
          </Button>
        </>
      )}
      {phase === 'waiting' && (
        <>
          <WifiOff aria-hidden="true" />
          <span>Waiting for a connection. This will save when you are back online.</span>
        </>
      )}
      {phase === 'saving' && slow && <span aria-hidden="true">Saving…</span>}
    </output>
  )
}

const asText = (value: LogValue | null) => (typeof value === 'number' || typeof value === 'string' ? String(value) : '')

/** A number or a note. It saves when the person leaves the field or presses Enter in a number. */
function TypedField(props: FieldControlProps) {
  const { field, value } = props
  const { state, shown, commit, revert, setError, error, notice } = useSaver(props)
  const [text, setText] = useState(asText(shown))
  const touched = useRef(false)
  const focused = useRef(false)
  const number = field.kind === 'number'
  const read = (input: string) => (number ? readNumberInput(input) : input)

  const parsed = parseLogValue(field, read(text))
  const refused = state.refusal && parsed.ok && sameValue(parsed.value, state.refusal.value) ? state.refusal.message : undefined

  // A newer value from the Worker replaces the text only when the person is not in the field and nothing is unsaved.
  const quiet = state.ops.length === 0 && error === undefined && refused === undefined
  const held = asText(value)
  useEffect(() => {
    if (quiet && !focused.current && held !== text) setText(held)
  }, [quiet, held, text])

  function leave() {
    if (touched.current) commit(read(text))
  }

  const shared = {
    name: field.id,
    value: text,
    onChange: (event: { target: { value: string } }) => {
      touched.current = true
      setError(undefined)
      setText(event.target.value)
      revert(read(event.target.value))
      // Typing saves nothing until the person leaves the field, so on a shared device it must keep their turn alive.
      stillActing()
    },
    onFocus: () => {
      focused.current = true
    },
    onBlur: () => {
      focused.current = false
      leave()
    },
    autoComplete: 'off',
    required: field.required,
  }

  return (
    <div className={styles.typed} data-testid="log-typed">
      <Field label={field.label} hint={number ? rangeHint(field) : undefined} error={error ?? refused} required={field.required}>
        {number ? (
          <Input
            {...shared}
            type="text"
            inputMode="decimal"
            enterKeyHint="done"
            className={styles.numberInput}
            onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                leave()
              }
            }}
          />
        ) : (
          <Textarea {...shared} rows={2} maxLength={500} enterKeyHint="done" />
        )}
      </Field>
      {notice}
    </div>
  )
}

type Answer = 'yes' | 'no' | ''

function YesNoField(props: FieldControlProps) {
  const { field } = props
  const { shown, state, commit, error, notice } = useSaver(props)
  const answer: Answer = shown === true ? 'yes' : shown === false ? 'no' : ''
  return (
    <div className={styles.choice}>
      <span className={styles.choiceLabel} aria-hidden="true">
        {field.label}
        {field.required && <span className={styles.required}> *</span>}
      </span>
      <SegmentedControl<Answer>
        label={field.label}
        options={[
          { value: 'yes', label: 'Yes' },
          { value: 'no', label: 'No' },
        ]}
        value={answer}
        onChange={(next) => commit(next === 'yes')}
      />
      {(error ?? state.refusal?.message) && (
        <p className={styles.error} role="alert">
          {error ?? state.refusal?.message}
        </p>
      )}
      {notice}
    </div>
  )
}

/** A list of moments. One tap adds the time now; each time can be taken off again. */
function TimesField(props: FieldControlProps) {
  const { field, value } = props
  const { business } = useSession()
  const { state, remove, tap, error, notice } = useSaver(props)
  const times = shownTimes(state, Array.isArray(value) ? value : [])

  return (
    <div className={styles.times} data-testid="log-times">
      <div className={styles.timesHead}>
        <span className={styles.choiceLabel}>
          {field.label}
          {field.required && (
            <span className={styles.required} aria-hidden="true">
              {' '}
              *
            </span>
          )}
        </span>
        <Button variant="secondary" icon={<Clock aria-hidden="true" />} onClick={tap} aria-label={`Add the time now to ${field.label}`}>
          Add now
        </Button>
      </div>
      {times.length > 0 ? (
        <ol className={styles.timeList} aria-label={field.label}>
          {times.map((instant) => (
            <li key={instant} className={styles.time}>
              <time dateTime={instant}>{formatClock(instant, business.timeZone)}</time>
              <IconButton size="sm" label={`Remove ${formatClock(instant, business.timeZone)}`} onClick={() => remove(instant)}>
                <X aria-hidden="true" />
              </IconButton>
            </li>
          ))}
        </ol>
      ) : (
        <p className={styles.none}>No times yet.</p>
      )}
      {(error ?? state.refusal?.message) && (
        <p className={styles.error} role="alert">
          {error ?? state.refusal?.message}
        </p>
      )}
      {notice}
    </div>
  )
}
