import { ClipboardList, Eye, ListChecks, Moon, Plus } from 'lucide-react'
import { Link } from 'react-router'
import type { DayResponse, TaskView } from '../../../shared/api.ts'
import { roleAtLeast, WORK_GRACE_MINUTES } from '../../../shared/domain.ts'
import { formatDuration } from '../../../shared/time.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { useSheet } from '../../lib/useSheet.ts'
import { Button, Card, EmptyState, Skeleton, useToast } from '../../ui/index.ts'
import { ChecklistCard } from './ChecklistCard.tsx'
import { useTaskChanges, useTicks, useToday } from './data.ts'
import { DayGlance } from './DayGlance.tsx'
import { TaskList } from './TaskList.tsx'
import { TaskSheet } from './TaskSheet.tsx'
import styles from './Today.module.css'

/** The person's own tasks: those on their shifts, and whole-day tasks where they work today. */
function tasksFor(day: DayResponse, personId: string): TaskView[] {
  return day.locations.flatMap((place) =>
    place.tasks.filter((task) => (task.shift ? task.shift.personId === personId : place.canWork)),
  )
}

/**
 * The tasks and checklists cards on Today. They sit in the page's grid as
 * siblings of the other cards, and render nothing while the tasks module is off.
 */
export function TodayWork() {
  const { business, viewer, device } = useSession()
  const enabled = business.modules.includes('tasks')
  const day = useToday(enabled)
  const toast = useToast()
  const ticks = useTicks((error) => toast({ message: error.message, tone: 'danger' }))
  const changes = useTaskChanges()
  const sheet = useSheet<{ locationId?: string }>()

  if (!enabled) return null
  if (day.isPending) {
    return (
      <div className={styles.loading} aria-busy="true" aria-label="Loading tasks and checklists">
        <Skeleton height="8rem" />
        <Skeleton height="12rem" />
      </div>
    )
  }
  if (day.isError) {
    return (
      <Card title="Tasks and checklists">
        <EmptyState title="Today’s tasks could not load" action={<Button onClick={() => void day.refetch()}>Try again</Button>}>
          Check your connection, then try again.
        </EmptyState>
      </Card>
    )
  }

  const data = day.data
  const manager = roleAtLeast(viewer.role, 'manager')
  const several = data.locations.filter((place) => place.runs.length > 0 || place.tasks.length > 0).length > 1
  const runs = data.locations.flatMap((place) => place.runs.map((run) => ({ run, place })))
  // A shared device serves everyone at its location, so it shows every task there.
  const tasks = manager || device ? data.locations.flatMap((place) => place.tasks) : tasksFor(data, viewer.personId)
  const canWork = (task: TaskView) => data.locations.find((place) => place.id === task.locationId)?.canWork ?? false
  const placeName = (task: TaskView) => (several ? data.locations.find((place) => place.id === task.locationId)?.name : undefined)
  const readOnly = !manager && runs.length > 0 && data.locations.every((place) => !place.canWork)

  return (
    <>
      {data.date !== data.today && (
        <aside className={styles.notice} data-testid="late-shift-notice">
          <Moon aria-hidden="true" />
          <p>
            <strong>Your shift from yesterday is still open.</strong> These are yesterday’s checklists and tasks. You can tick them off until {formatDuration(WORK_GRACE_MINUTES)} after your shift ends.
          </p>
        </aside>
      )}
      {readOnly && (
        <aside className={styles.notice} data-testid="read-only-notice">
          <Eye aria-hidden="true" />
          <p>
            <strong>You are not on shift today.</strong> You can read today’s checklists. Only people on today’s schedule can tick them off.
          </p>
        </aside>
      )}

      {manager && runs.length + tasks.length > 0 && <DayGlance day={data} title="Today at a glance" link />}

      <Card
        flush={tasks.length > 0}
        title={manager ? 'Tasks' : 'Your tasks'}
        className={styles.listCard}
        actions={
          manager && (
            <Button size="sm" icon={<Plus aria-hidden="true" />} onClick={() => sheet.show({})} aria-label="Add task">
              Add
            </Button>
          )
        }
      >
        {tasks.length > 0 ? (
          <TaskList
            tasks={tasks}
            label={manager ? 'Today’s tasks' : 'Your tasks today'}
            canWork={canWork}
            timeZone={business.timeZone}
            onComplete={ticks.completeTask}
            showPerson={manager}
            place={placeName}
            onRemove={
              manager
                ? (task) =>
                    changes.remove.mutateAsync(task.id).then(
                      () => toast({ message: 'Task removed.' }),
                      () => toast({ message: 'That task could not be removed. Try again.', tone: 'danger' }),
                    )
                : undefined
            }
          />
        ) : (
          <EmptyState icon={<ClipboardList />} title="No tasks today">
            {manager ? 'Add one for the day or for a shift.' : 'Tasks a manager gives you for today show up here.'}
          </EmptyState>
        )}
      </Card>

      {runs.map(({ run, place }) => (
        <ChecklistCard
          key={run.id}
          run={run}
          canWork={place.canWork}
          timeZone={business.timeZone}
          place={several ? place.name : undefined}
          onTick={ticks.tickItem}
        />
      ))}
      {runs.length === 0 && (
        <Card title="Checklists">
          <EmptyState icon={<ListChecks />} title="No checklists today">
            {roleAtLeast(viewer.role, 'owner') ? (
              <>
                Add opening and closing checklists in <Link to="/settings#checklists">Settings</Link>.
              </>
            ) : (
              'Opening and closing checklists for the day show up here.'
            )}
          </EmptyState>
        </Card>
      )}

      {manager && <TaskSheet key={sheet.key} sheet={sheet} date={data.date} locations={data.locations} weekStart={business.weekStart} />}
    </>
  )
}
