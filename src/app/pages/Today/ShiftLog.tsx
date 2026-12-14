import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Clock, NotebookPen, TriangleAlert, WifiOff, X } from 'lucide-react'
import { Link } from 'react-router'
import type { LogEntryView, LogFieldView, LogPlace } from '../../../shared/api.ts'
import { roleAtLeast } from '../../../shared/domain.ts'
import { parseLogValue, readNumberInput, type LogValue } from '../../../shared/log.ts'
import { formatTimeRange } from '../../../shared/time.ts'
import { ApiRequestError } from '../../lib/api.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { Button, Card, EmptyState, Field, IconButton, Input, SegmentedControl, Textarea } from '../../ui/index.ts'
import { useLogEntryChanges, useLogToday, type WriteOutcome } from '../Log/data.ts'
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

/** The message the Worker gave for the value, or null when the refusal was about something else. */
const valueMessage = (error: unknown) => (error instanceof ApiRequestError ? (error.fields.value ?? error.fields.at ?? null) : null)

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

interface Wanted {
  value: LogValue | null
  /** Called when the Worker refuses this value, so the field does not send the same text again. */
  onRefused?: () => void
}

type Phase = 'waiting' | 'failed' | 'saving' | null

/**
 * Keeps two values for a field: what the Worker last accepted (`held`) and what the person last committed
 * (`wanted`). Only one request is out at a time. Whenever one ends, however it ends, `wanted` is sent if it still
 * differs from `held`, so a late answer to an earlier value never leaves the screen and the Worker disagreeing.
 * A change counts as saved only once the Worker accepted it. A refusal about the value shows its reason beside the
 * field. Any other failure stays on screen with a way to send the same change again. While the browser is offline
 * the request waits, and the field says so.
 */
function useSaver({ field, slot, value, onSaved }: FieldControlProps) {
  const { business } = useSession()
  const held = useRef(value)
  const wanted = useRef<Wanted | null>(null)
  const flying = useRef(false)
  const stampRetry = useRef<string | null>(null)
  const [error, setError] = useState<string | undefined>()
  const [failed, setFailed] = useState(false)
  const { save, stamp } = useLogEntryChanges({
    saved: (input, outcome) => settle(input.value, outcome),
    stamped: (input, outcome) => stamped(input.at, outcome),
  })

  function pump() {
    const next = wanted.current
    if (flying.current || !next || same(next.value, held.current)) return false
    flying.current = true
    // An earlier "Saved" line must not stay up beside a change that is not saved yet.
    onSaved('')
    save.mutate({ ...slot, value: next.value })
    return true
  }

  function settle(sent: unknown, outcome: WriteOutcome) {
    flying.current = false
    const next = wanted.current
    const newest = next !== null && same(next.value, sent)
    if (outcome.ok) {
      held.current = outcome.entry?.value ?? null
    } else if (newest) {
      const message = valueMessage(outcome.failure)
      if (message) {
        wanted.current = null
        setError(message)
        next.onRefused?.()
      } else {
        setFailed(true)
      }
      onSaved('')
      return
    }
    if (pump()) return
    setFailed(false)
    if (outcome.ok) onSaved(sent === null ? `Cleared ${field.label}.` : `Saved ${field.label}.`)
  }

  function stamped(at: string, outcome: WriteOutcome) {
    if (outcome.ok) {
      held.current = outcome.entry?.value ?? null
      stampRetry.current = null
      setFailed(false)
      onSaved(`Added ${formatClock(at, business.timeZone)} to ${field.label}.`)
      return
    }
    const message = valueMessage(outcome.failure)
    if (message) setError(message)
    else {
      stampRetry.current = at
      setFailed(true)
    }
    onSaved('')
  }

  /** The person finished with a value: leaving a field, choosing an answer, taking a time off. */
  function commit(raw: unknown, onRefused?: () => void) {
    const parsed = parseLogValue(field, raw)
    if (!parsed.ok) {
      setError(parsed.message)
      return
    }
    setError(undefined)
    wanted.current = { value: parsed.value, onRefused }
    if (!flying.current && same(parsed.value, held.current)) setFailed(false)
    else pump()
  }

  /** Called as the person types: text that is back to what the Worker holds has nothing left to save. */
  function revert(raw: unknown) {
    const parsed = parseLogValue(field, raw)
    if (parsed.ok && !flying.current && same(parsed.value, held.current)) {
      wanted.current = null
      setFailed(false)
    }
  }

  function tap() {
    setError(undefined)
    onSaved('')
    stamp.mutate({ ...slot, at: new Date().toISOString() })
  }

  function retry() {
    setError(undefined)
    setFailed(false)
    const at = stampRetry.current
    if (at) {
      stampRetry.current = null
      stamp.mutate({ ...slot, at })
    } else pump()
  }

  const waiting = save.isPaused || stamp.isPaused
  const phase: Phase = waiting ? 'waiting' : failed ? 'failed' : save.isPending || stamp.isPending ? 'saving' : null
  const notice = <SaveState label={field.label} phase={phase} onRetry={retry} />
  return { commit, revert, tap, error, setError, notice }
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
function SaveState({ label, phase, onRetry }: { label: string; phase: Phase; onRetry: () => void }) {
  const slow = useAfter(phase === 'saving', 400)
  return (
    <output className={styles.notSaved} data-phase={phase ?? undefined} data-testid="log-save-state">
      {phase === 'failed' && (
        <>
          <TriangleAlert aria-hidden="true" />
          <span>Not saved. Check your connection, then try again.</span>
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
  const { commit, revert, error, setError, notice } = useSaver(props)
  const [text, setText] = useState(asText(value))
  // The server's reason applies to this text only; leaving the field again must not send it again.
  const [refused, setRefused] = useState<string | null>(null)
  const touched = useRef(false)
  const number = field.kind === 'number'
  const read = (input: string) => (number ? readNumberInput(input) : input)

  function leave() {
    if (!touched.current || text === refused) return
    commit(read(text), () => setRefused(text))
  }

  const shared = {
    name: field.id,
    value: text,
    onChange: (event: { target: { value: string } }) => {
      touched.current = true
      setError(undefined)
      setRefused(null)
      setText(event.target.value)
      revert(read(event.target.value))
    },
    onBlur: leave,
    autoComplete: 'off',
    required: field.required,
  }

  return (
    <div className={styles.typed} data-testid="log-typed">
      <Field label={field.label} hint={number ? rangeHint(field) : undefined} error={error} required={field.required}>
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
  const { field, value } = props
  const { commit, error, notice } = useSaver(props)
  const answer: Answer = value === true ? 'yes' : value === false ? 'no' : ''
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
      {error && (
        <p className={styles.error} role="alert">
          {error}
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
  const { commit, tap, error, notice } = useSaver(props)
  const times = Array.isArray(value) ? value : []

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
              <IconButton
                size="sm"
                label={`Remove ${formatClock(instant, business.timeZone)}`}
                onClick={() => commit(times.filter((other) => other !== instant))}
              >
                <X aria-hidden="true" />
              </IconButton>
            </li>
          ))}
        </ol>
      ) : (
        <p className={styles.none}>No times yet.</p>
      )}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      {notice}
    </div>
  )
}
