import { ArrowRight } from 'lucide-react'
import { Link } from 'react-router'
import type { DayResponse } from '../../../shared/api.ts'
import { Card } from '../../ui/index.ts'
import { Progress } from './ChecklistCard.tsx'
import { itemKey, shownDone, taskKey, usePendingTicks } from './tickQueue.ts'
import styles from './Today.module.css'

export interface DayGlanceProps {
  day: DayResponse
  title: string
  /** Links to the full day view. */
  link?: boolean
  /** Spans the whole grid, for a page that leads with it. */
  wide?: boolean
}

/** Every checklist and the day's tasks, each as a count and a bar, for a manager. */
export function DayGlance({ day, title, link = false, wide = false }: DayGlanceProps) {
  const waiting = usePendingTicks()
  const several = day.locations.filter((place) => place.runs.length > 0 || place.tasks.length > 0).length > 1
  const rows = day.locations.flatMap((place) => [
    ...place.runs.map((run) => ({
      key: run.id,
      name: run.name,
      place: place.name,
      done: run.items.filter((item) => shownDone(item.done, waiting.get(itemKey(item.id)))).length,
      total: run.items.length,
    })),
    ...(place.tasks.length > 0
      ? [
          {
            key: `tasks-${place.id}`,
            name: 'Tasks',
            place: place.name,
            done: place.tasks.filter((task) => shownDone(task.done, waiting.get(taskKey(task.id)))).length,
            total: place.tasks.length,
          },
        ]
      : []),
  ])

  return (
    <Card
      title={title}
      className={wide ? styles.wide : undefined}
      data-testid="day-glance"
      actions={
        link && (
          <Link to={`/day/${day.date}`} className={styles.textLink}>
            Day view
            <ArrowRight aria-hidden="true" />
          </Link>
        )
      }
    >
      <ul className={styles.glance}>
        {rows.map((row) => (
          <li key={row.key} className={styles.glanceRow}>
            <span className={styles.glanceName}>
              {row.name}
              {several && <span className={styles.glancePlace}>{row.place}</span>}
            </span>
            <span className={styles.glanceCount} data-complete={row.done === row.total || undefined}>
              {row.done} of {row.total}
            </span>
            <Progress done={row.done} total={row.total} label={`${row.name}${several ? `, ${row.place}` : ''} progress`} />
          </li>
        ))}
      </ul>
    </Card>
  )
}
