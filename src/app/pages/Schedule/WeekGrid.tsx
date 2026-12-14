import { useLayoutEffect, useMemo, useRef, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { Plus, StickyNote, TriangleAlert } from 'lucide-react'
import type { ScheduleSpecialDay, ScheduleWeekResponse, ShiftSummary } from '../../../shared/api.ts'
import { isClosure, minutesByDay, minutesByPerson, shiftMinutes, totalMinutes } from '../../../shared/schedule.ts'
import {
  formatDate,
  formatDuration,
  formatTimeRangeShort,
  weekdayName,
  weekdayOf,
  type IsoDate,
} from '../../../shared/time.ts'
import { cx } from '../../lib/cx.ts'
import { isUnsaved } from './data.ts'
import { dayNote, formatHours, initialOf, reasonsByShift, shiftLabel, specialDayText, withReasons, type CellRef } from './labels.ts'
import styles from './Schedule.module.css'

export interface WeekGridProps {
  week: ScheduleWeekResponse
  days: IsoDate[]
  today: IsoDate
  timeZone: string
  locationName: string
  /** Managers add, open and move shifts. Everyone else reads. */
  canEdit: boolean
  onAdd: (cell: CellRef) => void
  onOpen: (shift: ShiftSummary) => void
  onMove: (shift: ShiftSummary, to: CellRef) => void
}

const DRAG_THRESHOLD = 6

/** What a chip needs to know to land well after a move: where it was, and whether it held focus. */
interface Landing {
  id: string
  from: DOMRect | null
  focus: boolean
}

const cellKey = (personId: string, date: IsoDate) => `${personId}|${date}`

/**
 * The week for a laptop: people down the side, days across the top, hours
 * added up along both edges. It is a real table, so a screen reader reads
 * each shift with its person and its day.
 */
export function WeekGrid({ week, days, today, timeZone, locationName, canEdit, onAdd, onOpen, onMove }: WeekGridProps) {
  const landingRef = useRef<Landing | null>(null)

  const { cells, perPerson, perDay, total } = useMemo(() => {
    const byCell = new Map<string, ShiftSummary[]>()
    for (const shift of week.shifts) {
      const key = cellKey(shift.personId, shift.date)
      byCell.set(key, [...(byCell.get(key) ?? []), shift])
    }
    return {
      cells: byCell,
      perPerson: minutesByPerson(week.shifts, timeZone),
      perDay: minutesByDay(week.shifts, timeZone),
      total: totalMinutes(week.shifts, timeZone),
    }
  }, [week.shifts, timeZone])

  const reasons = useMemo(() => reasonsByShift(week), [week])
  const special = new Map(week.specialDays.map((day) => [day.date, day]))
  const closed = (date: IsoDate) => {
    const day = special.get(date)
    return Boolean(day && isClosure(day))
  }
  const people = canEdit ? week.people : week.people.filter((person) => perPerson.has(person.id))
  const draft = week.state === 'draft'

  function moveByKey(shift: ShiftSummary, key: string) {
    const column = days.indexOf(shift.date)
    const row = people.findIndex((person) => person.id === shift.personId)
    const step = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1
    let to: CellRef | null = null
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      let next = column + step
      while (days[next] && closed(days[next] as IsoDate)) next += step
      if (days[next]) to = { personId: shift.personId, date: days[next] as IsoDate }
    } else {
      const person = people[row + step]
      if (person) to = { personId: person.id, date: shift.date }
    }
    if (!to) return
    landingRef.current = { id: shift.id, from: null, focus: true }
    onMove(shift, to)
  }

  return (
    <section className={styles.gridScroll} aria-label="Week schedule">
      <table className={styles.grid} data-testid="week-grid">
        <caption className="visually-hidden">
          Schedule for {locationName}, {formatDate(days[0] ?? today, 'full')} to {formatDate(days.at(-1) ?? today, 'full')}
        </caption>
        <thead>
          <tr>
            <th scope="col" className={cx(styles.corner, styles.personHead)}>
              Team
            </th>
            {days.map((date) => (
              <DayHeader key={date} date={date} today={today} special={special.get(date)} />
            ))}
          </tr>
        </thead>
        <tbody>
          {people.map((person) => (
            <tr key={person.id}>
              <th
                scope="row"
                className={styles.personHead}
                aria-label={`${person.displayName}, ${formatHours(perPerson.get(person.id) ?? 0)} this week`}
              >
                <div className={styles.person}>
                  <span className={styles.avatar} aria-hidden="true">
                    {initialOf(person.displayName)}
                  </span>
                  <span className={styles.personName}>{person.displayName}</span>
                  <span className={styles.personTotal} data-testid={`total-${person.id}`}>
                    {formatHours(perPerson.get(person.id) ?? 0)}
                  </span>
                </div>
              </th>
              {days.map((date) => {
                const shifts = cells.get(cellKey(person.id, date)) ?? []
                const isClosed = closed(date)
                const note = isClosed ? null : dayNote(week, person.id, date)
                return (
                  <td
                    key={date}
                    className={cx(styles.cell, date === today && styles.todayColumn, isClosed && styles.closedCell, note?.kind === 'time_off' && styles.awayCell)}
                    data-person={person.id}
                    data-date={date}
                    data-closed={isClosed || undefined}
                    data-away={note?.kind}
                  >
                    <div className={styles.cellStack}>
                      {note && <span className={cx(styles.cellNote, note.kind === 'time_off' && styles.cellNoteAway)}>{note.text}</span>}
                      {shifts.map((shift) => (
                        <ShiftChip
                          key={shift.id}
                          shift={shift}
                          label={shiftLabel(shift, person.displayName, timeZone)}
                          reasons={reasons.get(shift.id) ?? NO_REASONS}
                          timeZone={timeZone}
                          draft={draft}
                          canEdit={canEdit}
                          landingRef={landingRef}
                          onOpen={onOpen}
                          onMove={onMove}
                          onKeyMove={moveByKey}
                        />
                      ))}
                      {canEdit && !isClosed && (
                        <button
                          type="button"
                          className={cx(styles.addCell, shifts.length > 0 && styles.addCellMore)}
                          aria-label={`Add a shift for ${person.displayName} on ${formatDate(date, 'full')}`}
                          onClick={() => onAdd({ personId: person.id, date })}
                        >
                          <Plus aria-hidden="true" />
                        </button>
                      )}
                      {isClosed && shifts.length === 0 && <span className="visually-hidden">Closed</span>}
                    </div>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" className={cx(styles.personHead, styles.totalHead)}>
              <span>Total</span>
              <span className={styles.grandTotal} data-testid="total-week">
                {formatHours(total)}
              </span>
            </th>
            {days.map((date) => (
              <td key={date} className={cx(styles.dayTotal, date === today && styles.todayColumn)} data-testid={`total-${date}`}>
                {formatHours(perDay.get(date) ?? 0)}
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
      {people.length === 0 && (
        <p className={styles.gridEmpty}>{canEdit ? 'Nobody is on the team yet. Invite people to start a schedule.' : 'Nobody is scheduled this week.'}</p>
      )}
    </section>
  )
}

function DayHeader({ date, today, special }: { date: IsoDate; today: IsoDate; special: ScheduleSpecialDay | undefined }) {
  const isToday = date === today
  return (
    <th scope="col" className={cx(styles.dayHead, isToday && styles.todayColumn)} aria-current={isToday ? 'date' : undefined}>
      <span className="visually-hidden">
        {formatDate(date, 'full')}
        {isToday ? ', today' : ''}
      </span>
      <span className={styles.dayHeadText} aria-hidden="true">
        <span className={styles.weekday}>{weekdayName(weekdayOf(date), 'short')}</span>
        <span className={cx(styles.dayNumber, isToday && styles.dayNumberToday)}>{Number(date.slice(8))}</span>
      </span>
      {special && (
        <span className={cx(styles.special, isClosure(special) && styles.specialClosed)} data-testid={`special-${date}`}>
          <span className={styles.specialLabel}>{special.label}</span>
          <span className={styles.specialHours}>
            {isClosure(special) ? 'Closed' : formatTimeRangeShort(special.opens ?? 0, special.closes ?? 0)}
          </span>
          <span className="visually-hidden">{specialDayText(special)}</span>
        </span>
      )}
    </th>
  )
}

const NO_REASONS: readonly string[] = []

interface ShiftChipProps {
  shift: ShiftSummary
  label: string
  /** Why the shift is in conflict. Empty for most shifts. */
  reasons: readonly string[]
  timeZone: string
  draft: boolean
  canEdit: boolean
  landingRef: RefObject<Landing | null>
  onOpen: (shift: ShiftSummary) => void
  onMove: (shift: ShiftSummary, to: CellRef) => void
  onKeyMove: (shift: ShiftSummary, key: string) => void
}

const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])
// The Web Animations API cannot read a custom property, so this repeats --ease-out from tokens.css.
const SETTLE = { duration: 320, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' } as const

function dropCellAt(x: number, y: number): HTMLElement | null {
  const cell = document.elementFromPoint(x, y)?.closest<HTMLElement>('td[data-person]')
  return cell && !cell.dataset.closed ? cell : null
}

function ShiftChip({ shift, label, reasons, timeZone, draft, canEdit, landingRef, onOpen, onMove, onKeyMove }: ShiftChipProps) {
  const ref = useRef<HTMLButtonElement>(null)
  const drag = useRef<{ x: number; y: number; active: boolean; over: HTMLElement | null } | null>(null)
  const dragged = useRef(false)
  const movable = canEdit && !isUnsaved(shift)

  // A moved chip mounts in its new cell. It travels there from where it was let go, and keeps the focus it had.
  useLayoutEffect(() => {
    const chip = ref.current
    const arrived = landingRef.current
    if (!chip || arrived?.id !== shift.id) return
    landingRef.current = null
    if (arrived.focus) chip.focus()
    if (!arrived.from || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const now = chip.getBoundingClientRect()
    chip.animate([{ translate: `${arrived.from.left - now.left}px ${arrived.from.top - now.top}px` }, { translate: '0 0' }], SETTLE)
  }, [landingRef, shift.id])

  function endDrag(chip: HTMLElement) {
    drag.current?.over?.removeAttribute('data-drop')
    drag.current = null
    chip.removeAttribute('data-dragging')
    chip.style.translate = ''
  }

  function onPointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    // A finger scrolls the page. Touch moves a shift through the editor instead.
    if (!movable || event.button !== 0 || event.pointerType === 'touch') return
    drag.current = { x: event.clientX, y: event.clientY, active: false, over: null }
    dragged.current = false
  }

  function onPointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const state = drag.current
    const chip = event.currentTarget
    if (!state) return
    const dx = event.clientX - state.x
    const dy = event.clientY - state.y
    if (!state.active) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      state.active = true
      dragged.current = true
      chip.setPointerCapture(event.pointerId)
      chip.setAttribute('data-dragging', '')
    }
    chip.style.translate = `${dx}px ${dy}px`
    const home = chip.closest('td')
    const cell = dropCellAt(event.clientX, event.clientY)
    const over = cell === home ? null : cell
    if (over !== state.over) {
      state.over?.removeAttribute('data-drop')
      over?.setAttribute('data-drop', '')
      state.over = over
    }
  }

  function onPointerUp(event: ReactPointerEvent<HTMLButtonElement>) {
    const state = drag.current
    const chip = event.currentTarget
    if (!state?.active) {
      drag.current = null
      return
    }
    const from = chip.getBoundingClientRect()
    const { person, date } = state.over?.dataset ?? {}
    endDrag(chip)
    if (person && date) {
      landingRef.current = { id: shift.id, from, focus: false }
      onMove(shift, { personId: person, date })
    } else if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const home = chip.getBoundingClientRect()
      chip.animate([{ translate: `${from.left - home.left}px ${from.top - home.top}px` }, { translate: '0 0' }], SETTLE)
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'Escape' && drag.current?.active) {
      endDrag(event.currentTarget)
      return
    }
    if (!movable || !event.altKey || !ARROWS.has(event.key)) return
    event.preventDefault()
    onKeyMove(shift, event.key)
  }

  const face = (
    <>
      <span className={styles.chipTime}>{formatTimeRangeShort(shift.starts, shift.ends)}</span>
      <span className={styles.chipMeta}>
        {formatDuration(shiftMinutes(shift, timeZone))}
        {shift.note && <StickyNote className={styles.chipNote} aria-hidden="true" />}
        {reasons.length > 0 && <TriangleAlert className={styles.chipWarning} aria-hidden="true" />}
      </span>
    </>
  )

  if (!canEdit) {
    return (
      <div className={styles.chip} data-shift-id={shift.id}>
        <span className="visually-hidden">{label}</span>
        <span className={styles.chipFace} aria-hidden="true">
          {face}
        </span>
      </div>
    )
  }

  return (
    <button
      ref={ref}
      type="button"
      className={cx(styles.chip, styles.chipEditable, draft && styles.chipDraft, reasons.length > 0 && styles.chipConflict)}
      aria-label={withReasons(label, reasons)}
      title={reasons.length > 0 ? reasons.join(' ') : undefined}
      data-conflict={reasons.length > 0 || undefined}
      aria-keyshortcuts={movable ? 'Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown' : undefined}
      data-shift-id={shift.id}
      data-saving={isUnsaved(shift) || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={(event) => endDrag(event.currentTarget)}
      onKeyDown={onKeyDown}
      onClick={() => {
        if (dragged.current) {
          dragged.current = false
          return
        }
        if (!isUnsaved(shift)) onOpen(shift)
      }}
    >
      {face}
    </button>
  )
}
