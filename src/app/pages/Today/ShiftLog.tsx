import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Clock, NotebookPen, TriangleAlert, WifiOff, X } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import type { LogEntryView, LogFieldView, LogPlace } from '../../../shared/api.ts'
import { roleAtLeast } from '../../../shared/domain.ts'
import { parseLogValue, readNumberInput, type LogValue } from '../../../shared/log.ts'
import { formatTimeRange } from '../../../shared/time.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { Button, Card, EmptyState, Field, IconButton, Input, SegmentedControl, Textarea } from '../../ui/index.ts'
import { commitWanted, removeTime, retrySlot, revertWanted, sameValue, stampNow, useLogToday, useSlotSync } from '../Log/data.ts'
import { formatClock, formatLogValue, rangeHint } from '../Log/format.ts'
import styles from '../Log/Log.module.css'

/**
 * The shift log on Today: one card per place the person works that day, with
 * the business's fields to fill in. It renders nothing while the module is
 * off or the person has no shift.
 */
export function ShiftLog() {
  const { business, viewer } = useSession()
  const enabled = business.modules.includes('shift_log')
  const log = useLogToday(enabled)

  if (!enabled || log.isPending) return null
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
    <LogCard key={place.locationId} place={place} fields={fields} date={date} entries={log.data.entries} several={places.length > 1} />
  ))
}

interface LogCardProps {
  place: LogPlace
  fields: LogFieldView[]
  entries: LogEntryView[]
  date: string
  several: boolean
}

function LogCard({ place, fields, entries, date, several }: LogCardProps) {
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
            slot: { fieldId: field.id, locationId: place.locationId, date },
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
  slot: { fieldId: string; locationId: string; date: string }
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

type Phase = 'waiting' | 'failed' | 'saving' | null

/**
 * What a field shows and does about saving. The committed value and the state of every write live in TanStack's
 * caches (see `useSlotSync`), so leaving Today and coming back shows the same truth. A change counts as saved only
 * once the Worker accepted it. A refusal about the value shows its reason beside the field. Any other failure stays
 * on screen with a way to send it again, and while the browser is offline the request waits and the field says so.
 */
function useSaver({ field, slot, value, onSaved }: FieldControlProps) {
  const queryClient = useQueryClient()
  const { business } = useSession()
  const sync = useSlotSync(slot)
  const [error, setError] = useState<string | undefined>()
  const lastMessage = useRef(`Saved ${field.label}.`)
  const wasBusy = useRef(false)
  const shown = sync.wanted ? sync.wanted.value : value
  const busy = sync.saving || sync.waiting
  const intent = sync.wanted !== null || sync.removals.length > 0

  // A line from an earlier save must not stay up beside one that is not finished or not saved.
  useEffect(() => {
    if (busy) {
      wasBusy.current = true
      onSaved('')
    } else if (sync.failed) onSaved('')
    else if (wasBusy.current && !intent && !sync.refusal) {
      wasBusy.current = false
      onSaved(lastMessage.current)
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
    if (sync.refusal && sameValue(parsed.value, sync.refusal.value)) return
    lastMessage.current = parsed.value === null ? `Cleared ${field.label}.` : `Saved ${field.label}.`
    commitWanted(queryClient, slot, parsed.value)
  }

  /** Called as the person types: text that is back to what the Worker holds has nothing left to save. */
  function revert(raw: unknown) {
    const parsed = parseLogValue(field, raw)
    if (parsed.ok) revertWanted(queryClient, slot, parsed.value)
  }

  function remove(instant: string) {
    lastMessage.current = `Saved ${field.label}.`
    removeTime(queryClient, slot, instant)
  }

  function tap() {
    setError(undefined)
    const at = new Date().toISOString()
    lastMessage.current = `Added ${formatClock(at, business.timeZone)} to ${field.label}.`
    stampNow(queryClient, slot, at)
  }

  const retry = () => retrySlot(queryClient, slot, sync.failedStamps)
  const phase: Phase = sync.waiting ? 'waiting' : sync.failed ? 'failed' : sync.saving ? 'saving' : null
  const notice = <SaveState label={field.label} phase={phase} unsavedTimes={sync.failedStamps.length} onRetry={retry} />
  // Nothing is pending, failed or refused, so the field may take a newer value the Worker holds.
  const quiet = !busy && !intent && !sync.failed && !sync.refusal && error === undefined
  return { sync, shown, quiet, commit, revert, remove, tap, error, setError, notice }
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
function SaveState({ label, phase, unsavedTimes, onRetry }: { label: string; phase: Phase; unsavedTimes: number; onRetry: () => void }) {
  const slow = useAfter(phase === 'saving', 400)
  return (
    <output className={styles.notSaved} data-phase={phase ?? undefined} data-testid="log-save-state">
      {phase === 'failed' && (
        <>
          <TriangleAlert aria-hidden="true" />
          <span>{unsavedTimes > 1 ? `${unsavedTimes} times are not saved.` : 'Not saved.'} Check your connection, then try again.</span>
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
  const { sync, shown, quiet, commit, revert, setError, error, notice } = useSaver(props)
  const [text, setText] = useState(asText(shown))
  const touched = useRef(false)
  const focused = useRef(false)
  const number = field.kind === 'number'
  const read = (input: string) => (number ? readNumberInput(input) : input)

  // A newer value from the Worker replaces the text only when the person is not in the field and nothing is unsaved.
  const held = asText(value)
  useEffect(() => {
    if (quiet && !focused.current && held !== text) setText(held)
  }, [quiet, held, text])

  const parsed = parseLogValue(field, read(text))
  const refused = sync.refusal && parsed.ok && sameValue(parsed.value, sync.refusal.value) ? sync.refusal.message : undefined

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
  const { shown, sync, commit, error, notice } = useSaver(props)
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
      {(error ?? sync.refusal?.message) && (
        <p className={styles.error} role="alert">
          {error ?? sync.refusal?.message}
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
  const { sync, remove, tap, error, notice } = useSaver(props)
  // The Worker's list, the times being sent now, less the ones being taken off.
  const held = Array.isArray(value) ? value : []
  const times = [...new Set([...held, ...sync.pendingStamps])].filter((instant) => !sync.removals.includes(instant)).toSorted()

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
      {(error ?? sync.refusal?.message) && (
        <p className={styles.error} role="alert">
          {error ?? sync.refusal?.message}
        </p>
      )}
      {notice}
    </div>
  )
}
