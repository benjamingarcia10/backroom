import { CircleCheck } from 'lucide-react'
import type { ChecklistRunView } from '../../../shared/api.ts'
import { Badge, Card } from '../../ui/index.ts'
import { itemKey, shownDone, usePendingTicks } from './tickQueue.ts'
import { TickRow } from './TickRow.tsx'
import styles from './Today.module.css'

export interface ChecklistCardProps {
  run: ChecklistRunView
  canWork: boolean
  timeZone: string
  /** Shown under the title when the business has more than one location. */
  place?: string
  onTick: (id: string, done: boolean) => void
}

/** Counts an item as done the moment it is tapped, so the count moves with the tick. */
function useShownDone(run: ChecklistRunView): number {
  const waiting = usePendingTicks()
  return run.items.filter((item) => shownDone(item.done, waiting.get(itemKey(item.id)))).length
}

export function Progress({ done, total, label }: { done: number; total: number; label: string }) {
  const complete = total > 0 && done === total
  return (
    <div className={styles.progress} data-complete={complete || undefined}>
      <progress className={styles.progressTrack} max={Math.max(total, 1)} value={done} aria-label={label} aria-valuetext={`${done} of ${total} done`} />
    </div>
  )
}

/** One day's checklist: a count, a bar, and one row per item. */
export function ChecklistCard({ run, canWork, timeZone, place, onTick }: ChecklistCardProps) {
  const done = useShownDone(run)
  const total = run.items.length
  const complete = done === total
  return (
    <Card
      flush
      title={run.name}
      description={place}
      className={styles.listCard}
      data-testid="checklist"
      aria-label={`${run.name} checklist${place ? `, ${place}` : ''}`}
      actions={
        complete ? (
          <Badge tone="success" icon={<CircleCheck aria-hidden="true" />}>
            All done
          </Badge>
        ) : (
          <span className={styles.count} data-testid="checklist-count">
            {done} of {total}
          </span>
        )
      }
    >
      <Progress done={done} total={total} label={`${run.name} progress`} />
      <ul className={styles.ticks} aria-label={`${run.name} items`}>
        {run.items.map((item) => (
          <TickRow
            key={item.id}
            tickKey={itemKey(item.id)}
            label={item.label}
            done={item.done}
            canWork={canWork}
            timeZone={timeZone}
            onToggle={(value) => onTick(item.id, value)}
          />
        ))}
      </ul>
    </Card>
  )
}
