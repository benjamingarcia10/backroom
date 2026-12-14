import { Repeat, X } from 'lucide-react'
import type { TaskView } from '../../../shared/api.ts'
import { formatTimeRangeShort } from '../../../shared/time.ts'
import { IconButton } from '../../ui/index.ts'
import { taskKey } from './tickQueue.ts'
import { TickRow } from './TickRow.tsx'
import styles from './Today.module.css'

export interface TaskListProps {
  tasks: TaskView[]
  label: string
  /** Whether the viewer may complete the tasks of a location. */
  canWork: (task: TaskView) => boolean
  timeZone: string
  onComplete: (id: string, done: boolean) => void
  /** Shown when the list names other people's shifts. */
  showPerson?: boolean
  /** Offers a Remove button on each row, for a manager. */
  onRemove?: (task: TaskView) => void
  place?: (task: TaskView) => string | undefined
}

function context(task: TaskView, showPerson: boolean, place: string | undefined) {
  const parts = [
    place,
    task.shift
      ? `${showPerson ? `${task.shift.personName}’s shift, ` : 'Your shift, '}${formatTimeRangeShort(task.shift.starts, task.shift.ends)}`
      : 'Any time today',
  ].filter(Boolean)
  return (
    <>
      {task.recurring && <Repeat aria-label="Repeats weekly" className={styles.inlineIcon} />}
      {parts.join(' · ')}
    </>
  )
}

export function TaskList({ tasks, label, canWork, timeZone, onComplete, showPerson = false, onRemove, place }: TaskListProps) {
  return (
    <ul className={styles.ticks} aria-label={label}>
      {tasks.map((task) => (
        <TickRow
          key={task.id}
          tickKey={taskKey(task.id)}
          label={task.title}
          done={task.done}
          canWork={canWork(task)}
          timeZone={timeZone}
          onToggle={(done) => onComplete(task.id, done)}
          context={context(task, showPerson, place?.(task))}
          trailing={
            onRemove && (
              <IconButton label={`Remove task: ${task.title}`} size="sm" onClick={() => onRemove(task)}>
                <X aria-hidden="true" />
              </IconButton>
            )
          }
        />
      ))}
    </ul>
  )
}
