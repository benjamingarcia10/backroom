import { ChevronLeft, ChevronRight, ClipboardList, Plus, Repeat, X } from 'lucide-react'
import { Link, useParams } from 'react-router'
import type { DayLocation, DayResponse, RecurringTaskView } from '../../../shared/api.ts'
import { roleAtLeast } from '../../../shared/domain.ts'
import { addDays, formatDate, isIsoDate, todayIn } from '../../../shared/time.ts'
import { weekdaysSummary } from '../Settings/Checklists.tsx'
import { useSession } from '../../lib/bootstrap.ts'
import { useSheet } from '../../lib/useSheet.ts'
import { Button, Card, EmptyState, IconButton, List, ListRow, PageHeader, Skeleton, useToast } from '../../ui/index.ts'
import { DayLog } from '../Log/DayLog.tsx'
import NotFoundPage from '../NotFoundPage.tsx'
import { ChecklistCard } from './ChecklistCard.tsx'
import { useDay, useRecurring, useTaskChanges, useTicks } from './data.ts'
import { DayGlance } from './DayGlance.tsx'
import { TaskList } from './TaskList.tsx'
import { TaskSheet } from './TaskSheet.tsx'
import styles from './Today.module.css'

/** Any day's checklists and tasks, for a manager: who ticked what and when, today or on a past day. */
export default function DayPage() {
  const { business, viewer } = useSession()
  const params = useParams()
  const tasksOn = business.modules.includes('tasks')
  const logOn = business.modules.includes('shift_log')
  const allowed = roleAtLeast(viewer.role, 'manager') && (tasksOn || logOn)
  const today = todayIn(business.timeZone)
  const date = isIsoDate(params.date) ? params.date : null
  const day = useDay(allowed && tasksOn ? date : null)
  const recurring = useRecurring(allowed && tasksOn)

  if (!allowed || !date) return <NotFoundPage />

  const title = formatDate(date, 'full')
  const step = (offset: number) => `/day/${addDays(date, offset)}`

  return (
    <>
      <PageHeader
        title={title}
        description={
          !tasksOn
            ? 'The shift log for the day, by person.'
            : date === today
              ? 'Today’s checklists and tasks, as they are being worked.'
              : date < today
                ? 'A past day, as it was worked.'
                : 'A day ahead. Its checklists are made on the morning itself.'
        }
        actions={
          <nav className={styles.dayNav} aria-label="Days">
            <Link to={step(-1)} className={styles.dayStep} aria-label={`Previous day, ${formatDate(addDays(date, -1), 'full')}`}>
              <ChevronLeft aria-hidden="true" />
            </Link>
            {date !== today && (
              <Link to={`/day/${today}`} className={styles.dayToday}>
                Today
              </Link>
            )}
            <Link to={step(1)} className={styles.dayStep} aria-label={`Next day, ${formatDate(addDays(date, 1), 'full')}`}>
              <ChevronRight aria-hidden="true" />
            </Link>
          </nav>
        }
      />
      {!tasksOn ? null : day.isPending ? (
        <div className={styles.grid} aria-busy="true" aria-label="Loading the day">
          <Skeleton height="7rem" className={styles.wide} />
          <Skeleton height="14rem" />
          <Skeleton height="14rem" />
        </div>
      ) : day.isError ? (
        <Card>
          <EmptyState title="This day could not load" action={<Button onClick={() => void day.refetch()}>Try again</Button>}>
            Check your connection, then try again.
          </EmptyState>
        </Card>
      ) : (
        <DayBody day={day.data} recurring={recurring.data?.recurring ?? []} />
      )}
      {logOn && <DayLog date={date} />}
    </>
  )
}

function DayBody({ day, recurring }: { day: DayResponse; recurring: RecurringTaskView[] }) {
  const { business } = useSession()
  const toast = useToast()
  const ticks = useTicks((error) => toast({ message: error.message, tone: 'danger' }))
  const changes = useTaskChanges()
  const sheet = useSheet<{ locationId?: string }>()
  const several = day.locations.length > 1
  const empty = day.locations.every((place) => place.runs.length === 0 && place.tasks.length === 0)

  const remove = (id: string) =>
    changes.remove.mutateAsync(id).then(
      () => toast({ message: 'Task removed.' }),
      () => toast({ message: 'That task could not be removed. Try again.', tone: 'danger' }),
    )

  return (
    <div className={styles.grid}>
      {empty ? (
        <Card className={styles.wide}>
          <EmptyState
            icon={<ClipboardList />}
            title={day.date < day.today ? 'Nothing was recorded this day' : 'Nothing for this day yet'}
            action={<Button icon={<Plus aria-hidden="true" />} onClick={() => sheet.show({})}>Add a task</Button>}
          >
            {day.date > day.today
              ? 'Checklists for this day are made on the morning itself, from the checklists in Settings.'
              : 'No checklist ran and no task was set.'}
          </EmptyState>
        </Card>
      ) : (
        <DayGlance day={day} title="At a glance" wide />
      )}

      {day.locations.map((place: DayLocation) => (
        <section key={place.id} className={styles.place} aria-label={several ? place.name : undefined}>
          {several && (place.runs.length > 0 || place.tasks.length > 0) && <h2 className={styles.placeTitle}>{place.name}</h2>}
          {place.tasks.length > 0 && (
            <Card
              flush
              title="Tasks"
              className={styles.listCard}
              actions={
                <Button size="sm" icon={<Plus aria-hidden="true" />} onClick={() => sheet.show({ locationId: place.id })} aria-label={`Add task${several ? ` at ${place.name}` : ''}`}>
                  Add
                </Button>
              }
            >
              <TaskList
                tasks={place.tasks}
                label={`Tasks${several ? ` at ${place.name}` : ''}`}
                canWork={() => place.canWork}
                timeZone={business.timeZone}
                onComplete={ticks.completeTask}
                showPerson
                wholeDay={day.date === day.today ? 'Any time today' : 'Any time that day'}
                onRemove={(task) => void remove(task.id)}
              />
            </Card>
          )}
          {place.runs.map((run) => (
            <ChecklistCard key={run.id} run={run} canWork={place.canWork} timeZone={business.timeZone} onTick={ticks.tickItem} />
          ))}
        </section>
      ))}

      {!empty && day.locations.every((place) => place.tasks.length === 0) && (
        <Card title="Tasks">
          <EmptyState icon={<ClipboardList />} title="No tasks" action={<Button icon={<Plus aria-hidden="true" />} onClick={() => sheet.show({})}>Add a task</Button>}>
            Add one for the day or for a shift.
          </EmptyState>
        </Card>
      )}

      <RepeatingTasks recurring={recurring} locations={day.locations} />
      <TaskSheet key={sheet.key} sheet={sheet} date={day.date} locations={day.locations} weekStart={business.weekStart} />
    </div>
  )
}

function RepeatingTasks({ recurring, locations }: { recurring: RecurringTaskView[]; locations: DayLocation[] }) {
  const { business } = useSession()
  const toast = useToast()
  const changes = useTaskChanges()
  if (recurring.length === 0) return null
  const several = locations.length > 1
  return (
    <Card flush title="Repeating tasks" description="Each is added to its days automatically." className={`${styles.listCard} ${styles.wide}`}>
      <List label="Repeating tasks">
        {recurring.map((entry) => (
          <ListRow
            key={entry.id}
            leading={<Repeat aria-hidden="true" className={styles.inlineIcon} />}
            title={entry.title}
            detail={[weekdaysSummary(entry.weekdays, business.weekStart), several ? locations.find((place) => place.id === entry.locationId)?.name : undefined].filter(Boolean).join(' · ')}
            trailing={
              <IconButton
                label={`Stop repeating: ${entry.title}`}
                size="sm"
                onClick={() =>
                  changes.stopRepeating.mutateAsync(entry.id).then(
                    () => toast({ message: `“${entry.title}” no longer repeats. Days it was already added to keep it.` }),
                    () => toast({ message: 'That could not be changed. Try again.', tone: 'danger' }),
                  )
                }
              >
                <X aria-hidden="true" />
              </IconButton>
            }
          />
        ))}
      </List>
    </Card>
  )
}
