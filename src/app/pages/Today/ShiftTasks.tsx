import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import type { ShiftSummary } from '../../../shared/api.ts'
import { failureMessage } from '../../lib/form.ts'
import { Button, IconButton, Input, Skeleton, useToast } from '../../ui/index.ts'
import { useDay, useTaskChanges } from './data.ts'
import styles from './ShiftTasks.module.css'

export interface ShiftTasksProps {
  shift: ShiftSummary
  locationId: string
}

/**
 * The tasks on one shift, inside the schedule's shift editor. Adding or
 * removing a task saves at once and does not wait for the shift's own Save.
 */
export function ShiftTasks({ shift, locationId }: ShiftTasksProps) {
  const day = useDay(shift.date)
  const changes = useTaskChanges()
  const toast = useToast()
  const [title, setTitle] = useState('')
  const [error, setError] = useState<string | null>(null)
  const tasks = day.data?.locations.flatMap((place) => place.tasks).filter((task) => task.shift?.id === shift.id) ?? []

  function add() {
    const text = title.trim()
    if (!text) {
      setError('Say what needs doing.')
      return
    }
    changes.add.mutateAsync({ title: text, locationId, date: shift.date, shiftId: shift.id }).then(
      () => setTitle(''),
      (failure: unknown) => setError(failureMessage(failure)),
    )
  }

  return (
    <fieldset className={styles.group}>
      <legend className={styles.legend}>Tasks for this shift</legend>
      {day.isPending ? (
        <Skeleton height="2.75rem" />
      ) : tasks.length > 0 ? (
        <ul className={styles.list} aria-label="Tasks for this shift">
          {tasks.map((task) => (
            <li key={task.id} className={styles.task}>
              <span className={styles.title}>{task.title}</span>
              {task.done && <span className={styles.done}>Done</span>}
              <IconButton
                label={`Remove task: ${task.title}`}
                size="sm"
                onClick={() =>
                  changes.remove.mutateAsync(task.id).catch((failure: unknown) => toast({ message: failureMessage(failure), tone: 'danger' }))
                }
              >
                <X aria-hidden="true" />
              </IconButton>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.note}>None yet. The person sees these on Today.</p>
      )}
      <div className={styles.add}>
        <Input
          aria-label="New task for this shift"
          aria-invalid={error ? true : undefined}
          placeholder="Add a task"
          value={title}
          maxLength={120}
          autoComplete="off"
          enterKeyHint="enter"
          onChange={(event) => {
            setError(null)
            setTitle(event.target.value)
          }}
          onKeyDown={(event) => {
            // Enter adds the task here; it must not save the shift.
            if (event.key !== 'Enter') return
            event.preventDefault()
            add()
          }}
        />
        <Button icon={<Plus aria-hidden="true" />} loading={changes.add.isPending} onClick={add}>
          Add task
        </Button>
      </div>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </fieldset>
  )
}
