import { useRef, useState, type KeyboardEvent } from 'react'
import { Clock, NotebookPen, TriangleAlert, X } from 'lucide-react'
import { Link } from 'react-router'
import type { LogEntryView, LogFieldView, LogPlace } from '../../../shared/api.ts'
import { roleAtLeast } from '../../../shared/domain.ts'
import { parseLogValue, readNumberInput, type LogValue } from '../../../shared/log.ts'
import { formatTimeRange } from '../../../shared/time.ts'
import { ApiRequestError } from '../../lib/api.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { Button, Card, EmptyState, Field, IconButton, Input, SegmentedControl, Textarea } from '../../ui/index.ts'
import { useLogEntryChanges, useLogToday } from '../Log/data.ts'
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

interface Handlers {
  onSuccess: () => void
  onError: (failure: unknown) => void
}

/**
 * Sends one field's change and keeps what the person must know about it. A change counts as saved only once the
 * Worker accepted it. A refusal about the value shows its reason beside the field. Any other failure stays on
 * screen with a way to send the same change again.
 */
function useSaver({ field, slot, onSaved }: FieldControlProps) {
  const { save } = useLogEntryChanges()
  const [error, setError] = useState<string | undefined>()
  const [failed, setFailed] = useState(false)
  const again = useRef<() => void>(() => {})

  function attempt(start: (handlers: Handlers) => void, okMessage: string, hooks?: { accepted?: () => void; refused?: () => void }) {
    again.current = () => {
      setError(undefined)
      attempt(start, okMessage, hooks)
    }
    start({
      onSuccess: () => {
        setFailed(false)
        hooks?.accepted?.()
        onSaved(okMessage)
      },
      onError: (failure) => {
        const message = valueMessage(failure)
        setFailed(!message)
        if (message) {
          setError(message)
          hooks?.refused?.()
        }
        // An earlier "Saved" line must not stay up beside a change that was not saved.
        onSaved('')
      },
    })
  }

  function send(raw: unknown, hooks?: { accepted?: () => void; refused?: () => void }) {
    const parsed = parseLogValue(field, raw)
    if (!parsed.ok) {
      setError(parsed.message)
      return
    }
    setError(undefined)
    const okMessage = parsed.value === null ? `Cleared ${field.label}.` : `Saved ${field.label}.`
    attempt((handlers) => save.mutate({ ...slot, value: parsed.value }, handlers), okMessage, hooks)
  }

  const retry = () => again.current()
  const notice = <NotSaved label={field.label} show={failed} onRetry={retry} />
  return { send, attempt, error, setError, notice }
}

/** A lasting message beside the field, not a toast: a change that failed to save must not look saved. */
function NotSaved({ label, show, onRetry }: { label: string; show: boolean; onRetry: () => void }) {
  return (
    <output className={styles.notSaved} data-testid="log-not-saved">
      {show && (
        <>
          <TriangleAlert aria-hidden="true" />
          <span>Not saved. Check your connection, then try again.</span>
          <Button variant="secondary" className={styles.retry} onClick={onRetry} aria-label={`Try saving ${label} again`}>
            Try again
          </Button>
        </>
      )}
    </output>
  )
}

const asText = (value: LogValue | null) => (typeof value === 'number' || typeof value === 'string' ? String(value) : '')

/** A number or a note. It saves when the person leaves the field or presses Enter in a number. */
function TypedField(props: FieldControlProps) {
  const { field, value } = props
  const { send, error, setError, notice } = useSaver(props)
  const [text, setText] = useState(asText(value))
  const [saved, setSaved] = useState(asText(value))
  // The server's reason applies to this text only; leaving the field again must not send it again.
  const [refused, setRefused] = useState<string | null>(null)
  const number = field.kind === 'number'

  function commit() {
    if (text.trim() === saved.trim() || text === refused) return
    const sent = text
    send(number ? readNumberInput(text) : text, {
      accepted: () => setSaved(sent),
      refused: () => setRefused(sent),
    })
  }

  const shared = {
    name: field.id,
    value: text,
    onChange: (event: { target: { value: string } }) => {
      setError(undefined)
      setRefused(null)
      setText(event.target.value)
    },
    onBlur: commit,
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
                commit()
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
  const { send, error, notice } = useSaver(props)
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
        onChange={(next) => send(next === 'yes')}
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
  const { field, value, slot } = props
  const { business } = useSession()
  const { stamp } = useLogEntryChanges()
  const { send, attempt, error, setError, notice } = useSaver(props)
  const times = Array.isArray(value) ? value : []

  function tap() {
    setError(undefined)
    const at = new Date().toISOString()
    attempt((handlers) => stamp.mutate({ ...slot, at }, handlers), `Added ${formatClock(at, business.timeZone)} to ${field.label}.`)
  }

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
                onClick={() => send(times.filter((other) => other !== instant))}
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
