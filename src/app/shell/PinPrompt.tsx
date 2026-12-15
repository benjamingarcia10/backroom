import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Delete } from 'lucide-react'
import type { ActingPerson, DevicePeopleResponse, DevicePerson, UnlockResponse } from '../../shared/api.ts'
import { api, ApiRequestError } from '../lib/api.ts'
import { failureMessage } from '../lib/form.ts'
import { setActing, setPinAsker } from '../lib/pinGate.ts'
import { Button, Dialog, EmptyState } from '../ui/index.ts'
import styles from './PinPrompt.module.css'

const MAX_DIGITS = 8
const MIN_DIGITS = 4
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const

type Resolve = (person: ActingPerson | null) => void

/**
 * The PIN prompt of a shared device. Only a person's own tap opens it, such as
 * a tick while nobody is acting; they tap their name and enter their PIN on the
 * keypad, and the tick goes through under their name.
 */
export function PinPrompt() {
  const [open, setOpen] = useState(false)
  const resolver = useRef<Resolve | null>(null)

  useEffect(() => {
    setPinAsker(
      () =>
        new Promise<ActingPerson | null>((resolve) => {
          resolver.current = resolve
          setOpen(true)
        }),
    )
    return () => setPinAsker(null)
  }, [])

  const finish = useCallback((person: ActingPerson | null) => {
    setOpen(false)
    resolver.current?.(person)
    resolver.current = null
  }, [])

  return (
    <Dialog open={open} onClose={() => finish(null)} title="Who is this?" description="Your name goes on what you do next.">
      {open && <PinSteps onDone={finish} />}
    </Dialog>
  )
}

function PinSteps({ onDone }: { onDone: Resolve }) {
  const [person, setPerson] = useState<DevicePerson | null>(null)
  const people = useQuery({
    queryKey: ['device', 'people'],
    queryFn: () => api<DevicePeopleResponse>('/device/people'),
    staleTime: 0,
  })

  if (person) return <Keypad person={person} onBack={() => setPerson(null)} onDone={onDone} />
  if (people.isPending) return <p className={styles.note}>Loading names…</p>
  if (people.isError) {
    return (
      <EmptyState title="The names could not load" action={<Button onClick={() => void people.refetch()}>Try again</Button>}>
        Check the connection, then try again.
      </EmptyState>
    )
  }
  if (people.data.people.length === 0) {
    return (
      <EmptyState title="Nobody can use this device yet">
        Names appear here for people on today’s schedule at this location who have set a PIN in their account on their own phone.
      </EmptyState>
    )
  }
  return (
    <ul className={styles.people} aria-label="Choose your name">
      {people.data.people.map((entry, index) => (
        <li key={entry.personId}>
          <button type="button" className={styles.person} onClick={() => setPerson(entry)} data-autofocus={index === 0 ? '' : undefined}>
            <span className={styles.initial} aria-hidden="true">
              {Array.from(entry.displayName.trim())[0]?.toUpperCase() ?? '?'}
            </span>
            {entry.displayName}
          </button>
        </li>
      ))}
    </ul>
  )
}

function Keypad({ person, onBack, onDone }: { person: DevicePerson; onBack: () => void; onDone: Resolve }) {
  const [digits, setDigits] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const inputId = useId()
  const errorId = useId()

  useEffect(() => input.current?.focus(), [])

  const press = (digit: string) => {
    setError(null)
    setDigits((before) => (before.length < MAX_DIGITS ? before + digit : before))
  }
  const erase = () => setDigits((before) => before.slice(0, -1))

  const submit = async () => {
    if (busy) return
    if (digits.length < MIN_DIGITS) {
      setError(`Enter all of your PIN, at least ${MIN_DIGITS} digits.`)
      return
    }
    setBusy(true)
    try {
      const { acting } = await api<UnlockResponse>('/device/unlock', { method: 'POST', body: { personId: person.personId, pin: digits }, actingAs: null })
      setActing(acting)
      onDone(acting)
    } catch (caught) {
      setDigits('')
      setError(caught instanceof ApiRequestError ? caught.message : failureMessage(caught))
      setBusy(false)
    }
  }

  return (
    <form
      className={styles.keypadArea}
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <label className={styles.who} htmlFor={inputId}>
        PIN for <strong>{person.displayName}</strong>
      </label>
      {/* inputmode none: the keypad below stands in for the on-screen keyboard, and a hardware keyboard still types. */}
      <input
        ref={input}
        id={inputId}
        className={styles.pin}
        type="password"
        inputMode="none"
        autoComplete="off"
        maxLength={MAX_DIGITS}
        value={digits}
        onChange={(event) => {
          setError(null)
          setDigits(event.target.value.replace(/\D/g, '').slice(0, MAX_DIGITS))
        }}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        data-testid="pin-input"
        data-autofocus=""
      />
      <p id={errorId} className={styles.error} role="alert">
        {error}
      </p>
      <div className={styles.keypad}>
        {KEYS.map((key) => (
          <button key={key} type="button" className={styles.key} onClick={() => press(key)}>
            {key}
          </button>
        ))}
        <button type="button" className={styles.key} onClick={erase} aria-label="Delete last digit">
          <Delete aria-hidden="true" />
        </button>
        <button type="button" className={styles.key} onClick={() => press('0')}>
          0
        </button>
        <button type="submit" className={styles.key} data-variant="enter" aria-busy={busy}>
          OK
        </button>
      </div>
      <Button variant="ghost" onClick={onBack}>
        Not {person.displayName}?
      </Button>
    </form>
  )
}
