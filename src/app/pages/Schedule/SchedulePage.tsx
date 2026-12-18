import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { CalendarClock, Check, ChevronLeft, ChevronRight, Copy, EyeOff, Send } from 'lucide-react'
import type { LocationSummary, ShiftSummary, WorkplaceResponse } from '../../../shared/api.ts'
import { roleAtLeast } from '../../../shared/domain.ts'
import {
  addDays,
  formatDate,
  formatDateRange,
  isIsoDate,
  todayIn,
  weekOf,
  weekdayOf,
  type IsoDate,
  type Week,
} from '../../../shared/time.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { failureMessage } from '../../lib/form.ts'
import { LAPTOP, useMediaQuery } from '../../lib/useMediaQuery.ts'
import { useSheet } from '../../lib/useSheet.ts'
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  IconButton,
  PageHeader,
  SegmentedControl,
  Select,
  Skeleton,
  useToast,
} from '../../ui/index.ts'
import type { Conflict } from '../../../shared/conflicts.ts'
import { ConflictNotice } from './ConflictNotice.tsx'
import { heldConflicts, useSaving, useWeek, useWeekMutations, useWorkplace } from './data.ts'
import { DayList } from './DayList.tsx'
import { reasonsFor, type CellRef } from './labels.ts'
import { MyShifts } from './MyShifts.tsx'
import { ShiftEditor, type EditorTarget } from './ShiftEditor.tsx'
import { WeekGrid } from './WeekGrid.tsx'
import styles from './Schedule.module.css'

type View = 'team' | 'mine'

const VIEWS = [
  { value: 'team', label: 'Team' },
  { value: 'mine', label: 'My shifts' },
] as const

export default function SchedulePage() {
  const { business, viewer, device } = useSession()
  const [params, setParams] = useSearchParams()
  const [now] = useState(() => new Date())
  const today = todayIn(business.timeZone, now)
  const canEdit = roleAtLeast(viewer.role, 'manager')
  const workplace = useWorkplace()

  // Staff open the schedule to see when they work. Managers open it to build the week.
  const asked = params.get('view')
  // A shared device has no shifts of its own, so it shows the team's week at its location.
  const view: View = device ? 'team' : asked === 'team' || asked === 'mine' ? asked : canEdit ? 'team' : 'mine'
  const change = (values: Record<string, string | null>) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        for (const [name, value] of Object.entries(values)) {
          if (value === null) next.delete(name)
          else next.set(name, value)
        }
        return next
      },
      { replace: true },
    )

  return (
    <>
      <PageHeader title="Schedule" description={view === 'team' ? 'Who is working, by day and by week.' : 'Your shifts once a manager publishes them.'} />
      {!device && (
        <div className={styles.views}>
          <SegmentedControl label="View" options={VIEWS} value={view} onChange={(next) => change({ view: next })} />
        </div>
      )}
      {workplace.isPending ? (
        <WeekSkeleton />
      ) : workplace.isError || workplace.data.locations.length === 0 ? (
        <Card>
          <EmptyState title="The schedule could not load" action={<Button onClick={() => void workplace.refetch()}>Try again</Button>}>
            Check your connection, then try again.
          </EmptyState>
        </Card>
      ) : view === 'mine' ? (
        <MyShifts
          today={today}
          weekStart={business.weekStart}
          timeZone={business.timeZone}
          viewerName={viewer.displayName}
          locations={workplace.data.locations}
        />
      ) : (
        <TeamWeek
          workplace={workplace.data}
          today={today}
          canEdit={canEdit}
          timeZone={business.timeZone}
          week={weekOf(isIsoDate(params.get('week')) ? (params.get('week') as IsoDate) : today, business.weekStart)}
          locationId={params.get('location')}
          day={params.get('day')}
          onChange={change}
        />
      )}
    </>
  )
}

function WeekSkeleton() {
  return (
    <Card>
      <div className={styles.loadingRows} aria-busy="true" data-testid="week-loading">
        <Skeleton height="2.75rem" />
        <Skeleton height="2.75rem" />
        <Skeleton height="2.75rem" />
        <Skeleton height="2.75rem" />
      </div>
    </Card>
  )
}

interface TeamWeekProps {
  workplace: WorkplaceResponse
  today: IsoDate
  canEdit: boolean
  timeZone: string
  week: Week
  locationId: string | null
  day: string | null
  onChange: (values: Record<string, string | null>) => void
}

function fallbackTimes(location: LocationSummary, date: IsoDate) {
  const hours = location.hours.find((entry) => entry.weekday === weekdayOf(date))
  return hours && hours.opens < hours.closes ? { starts: hours.opens, ends: hours.closes } : { starts: 540, ends: 1020 }
}

function TeamWeek({ workplace, today, canEdit, timeZone, week, locationId, day, onChange }: TeamWeekProps) {
  const location = workplace.locations.find((candidate) => candidate.id === locationId) ?? (workplace.locations[0] as LocationSummary)
  const laptop = useMediaQuery(LAPTOP)
  const query = useWeek(location.id, week.start)
  const mutations = useWeekMutations(location.id, week.start)
  const saving = useSaving()
  const editor = useSheet<EditorTarget>()
  const [confirming, setConfirming] = useState(false)
  const [moved, setMoved] = useState('')
  // A move the Worker held back because of conflicts, waiting for the manager to keep it or let it go.
  const [heldMove, setHeldMove] = useState<{ shift: ShiftSummary; to: CellRef; conflicts: Conflict[] } | null>(null)
  const toast = useToast()

  const data = query.data?.weekStart === week.start && query.data.locationId === location.id ? query.data : undefined
  const selectedDay = day && week.days.includes(day) ? day : week.days.includes(today) ? today : week.start
  const templates = workplace.shiftTemplates.filter((template) => template.locationId === null || template.locationId === location.id)
  const report = (error: unknown) => toast({ message: failureMessage(error), tone: 'danger' })
  const goTo = (date: IsoDate) => onChange({ week: date, day: null })

  function move(shift: ShiftSummary, to: CellRef, override = false) {
    if (!data || (to.personId === shift.personId && to.date === shift.date)) return
    const { id, version, ...fields } = shift
    const name = data.people.find((person) => person.id === to.personId)?.displayName ?? ''
    mutations.update.mutateAsync({ id, version, fields: { ...fields, ...to }, override }).then(
      () => setMoved(`Moved to ${name}, ${formatDate(to.date, 'full')}.`),
      (error: unknown) => {
        const conflicts = heldConflicts(error)
        if (conflicts) setHeldMove({ shift, to, conflicts })
        else report(error)
      },
    )
  }

  function moveAnyway() {
    if (heldMove) move(heldMove.shift, heldMove.to, true)
    setHeldMove(null)
  }

  function publish() {
    setConfirming(false)
    mutations.publish
      .mutateAsync()
      .then(() => toast({ message: 'Week published. Everyone can see their shifts now.', tone: 'success' }), report)
  }

  function copy() {
    mutations.copy.mutateAsync().then(({ copied, skipped, flagged }) => {
      const left = skipped === 0 ? '' : ` ${skipped} left out: the day is closed or the person has left.`
      const marked = flagged === 0 ? '' : ` ${flagged === 1 ? '1 has a conflict and is' : `${flagged} have conflicts and are`} marked in the week.`
      toast({ message: `Copied ${copied === 1 ? '1 shift' : `${copied} shifts`} from last week.${left}${marked}`, tone: flagged > 0 ? 'info' : 'success' })
    }, report)
  }

  const empty = data?.shifts.length === 0
  const inConflict = new Set(data?.conflicts.map((conflict) => conflict.shiftId)).size
  const hidden = data && !canEdit && data.state === 'draft'

  return (
    <div className={styles.team}>
      <div className={styles.toolbar}>
        <div className={styles.weekNav}>
          <IconButton label="Previous week" onClick={() => goTo(addDays(week.start, -7))}>
            <ChevronLeft aria-hidden="true" />
          </IconButton>
          <h2 className={styles.range} aria-live="polite" data-testid="week-range">
            <span className={styles.rangeLong}>{formatDateRange(week, 'dated')}</span>
            <span className={styles.rangeShort}>{formatDateRange(week, 'short')}</span>
          </h2>
          <IconButton label="Next week" onClick={() => goTo(addDays(week.start, 7))}>
            <ChevronRight aria-hidden="true" />
          </IconButton>
          {!week.days.includes(today) && (
            <Button size="sm" variant="ghost" className={styles.today} onClick={() => onChange({ week: null, day: null })}>
              Today
            </Button>
          )}
        </div>

        {workplace.locations.length > 1 && (
          <div className={styles.location}>
            <Select aria-label="Location" value={location.id} onChange={(event) => onChange({ location: event.target.value })}>
              {workplace.locations.map((place) => (
                <option key={place.id} value={place.id}>
                  {place.name}
                </option>
              ))}
            </Select>
          </div>
        )}

        <div className={styles.state}>
          <output className={styles.saving}>{saving ? 'Saving…' : ''}</output>
          {data && canEdit && (
            <span data-testid="week-state">
              {data.state === 'published' ? (
                <Badge tone="success" icon={<Check aria-hidden="true" />}>
                  Published
                </Badge>
              ) : (
                <Badge tone="warning" icon={<EyeOff aria-hidden="true" />}>
                  Draft
                </Badge>
              )}
            </span>
          )}
          {data && canEdit && data.state === 'draft' && empty && (
            <Button icon={<Copy aria-hidden="true" />} loading={mutations.copy.isPending} onClick={copy}>
              Copy last week
            </Button>
          )}
          {data && canEdit && data.state === 'draft' && (
            <Button variant="primary" icon={<Send aria-hidden="true" />} loading={mutations.publish.isPending} onClick={() => setConfirming(true)}>
              Publish
            </Button>
          )}
        </div>
      </div>

      {canEdit && data?.state === 'draft' && (
        <p className={styles.draftNote} data-testid="draft-note">
          Only managers can see this week. Staff see it once you publish.
        </p>
      )}

      {query.isError && !data ? (
        <Card>
          <EmptyState title="This week could not load" action={<Button onClick={() => void query.refetch()}>Try again</Button>}>
            Check your connection, then try again.
          </EmptyState>
        </Card>
      ) : !data ? (
        <WeekSkeleton />
      ) : hidden ? (
        <Card>
          <EmptyState icon={<CalendarClock />} title="Not published yet">
            This week's schedule shows up here once a manager publishes it.
          </EmptyState>
        </Card>
      ) : laptop ? (
        <>
          <Card flush>
            <WeekGrid
              week={data}
              days={week.days}
              today={today}
              timeZone={timeZone}
              locationName={location.name}
              canEdit={canEdit}
              onAdd={(cell) => editor.show({ mode: 'add', ...cell })}
              onOpen={(shift) => editor.show({ mode: 'edit', shift })}
              onMove={move}
            />
          </Card>
          {canEdit && (
            <p className={styles.hint}>
              Click a cell to add a shift. Drag a shift to another day or person, or focus it and press Alt with an arrow key.
            </p>
          )}
        </>
      ) : (
        <DayList
          week={data}
          days={week.days}
          day={selectedDay}
          today={today}
          timeZone={timeZone}
          canEdit={canEdit}
          onSelectDay={(date) => onChange({ day: date })}
          onAdd={(date) => editor.show({ mode: 'add', date })}
          onOpen={(shift) => editor.show({ mode: 'edit', shift })}
        />
      )}

      <output className="visually-hidden">{moved}</output>

      {data && canEdit && (
        <ShiftEditor
          key={editor.key}
          sheet={editor}
          week={data}
          days={week.days}
          templates={templates}
          fallbackTimes={fallbackTimes(location, editor.target?.mode === 'add' ? editor.target.date : week.start)}
          timeZone={timeZone}
          mutations={mutations}
        />
      )}

      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Publish this week?"
        description={`${location.name}, ${formatDateRange(week, 'dated')}`}
        footer={
          <>
            <Button onClick={() => setConfirming(false)}>Not yet</Button>
            <Button variant="primary" data-autofocus onClick={publish}>
              Publish
            </Button>
          </>
        }
      >
        <p>Everyone will see their shifts. You can still change a published week, and each change shows at once.</p>
        {inConflict > 0 && (
          <p className={styles.publishWarning} data-testid="publish-conflicts">
            {inConflict === 1 ? '1 shift has a conflict.' : `${inConflict} shifts have conflicts.`} They are marked in the week.
          </p>
        )}
      </Dialog>

      <Dialog
        open={heldMove !== null}
        onClose={() => setHeldMove(null)}
        title="Move this shift anyway?"
        footer={
          <>
            <Button data-autofocus onClick={() => setHeldMove(null)}>
              Leave it
            </Button>
            <Button variant="primary" onClick={moveAnyway}>
              Save anyway
            </Button>
          </>
        }
      >
        {heldMove && data && <ConflictNotice title="This move has a conflict" reasons={reasonsFor(heldMove.conflicts, data)} />}
      </Dialog>
    </div>
  )
}
