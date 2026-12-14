import { NotebookPen } from 'lucide-react'
import { Link } from 'react-router'
import type { LogDayRow, LogFieldView } from '../../../shared/api.ts'
import { formatTimeRange, type IsoDate } from '../../../shared/time.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { Button, Card, EmptyState, Skeleton } from '../../ui/index.ts'
import { useLogDay } from './data.ts'
import { formatLogValue } from './format.ts'
import styles from './Log.module.css'

/** The shift log of one day, for a manager: each person's entries under their shift. */
export function DayLog({ date }: { date: IsoDate }) {
  const log = useLogDay(date)

  if (log.isPending) return <Skeleton height="10rem" className={styles.daySection} />
  if (log.isError) {
    return (
      <Card title="Shift log" className={styles.daySection}>
        <EmptyState title="The shift log could not load" action={<Button onClick={() => void log.refetch()}>Try again</Button>}>
          Check your connection, then try again.
        </EmptyState>
      </Card>
    )
  }
  const { fields, rows } = log.data
  const logged = rows.filter((row) => row.entries.length > 0 || row.shifts.length > 0)
  const several = new Set(logged.map((row) => row.locationId)).size > 1

  return (
    <Card flush={logged.length > 0 && fields.length > 0} title="Shift log" aria-label="Shift log" className={`${styles.dayCard} ${styles.daySection}`} data-testid="day-log">
      {fields.length === 0 ? (
        <EmptyState icon={<NotebookPen />} title="No log fields yet">
          Choose what staff record on each shift in <Link to="/log/fields">Shift log fields</Link>.
        </EmptyState>
      ) : logged.length === 0 ? (
        <EmptyState icon={<NotebookPen />} title="Nobody worked or logged this day" />
      ) : (
        logged.map((row) => <PersonLog key={`${row.personId}|${row.locationId}`} row={row} fields={fields} place={several ? row.locationName : undefined} />)
      )}
    </Card>
  )
}

function PersonLog({ row, fields, place }: { row: LogDayRow; fields: LogFieldView[]; place: string | undefined }) {
  const { business } = useSession()
  const shown = fields.filter((field) => !field.archived || row.entries.some((entry) => entry.fieldId === field.id))
  const shifts = row.shifts.map((shift) => formatTimeRange(shift.starts, shift.ends)).join(', ')

  return (
    <section className={styles.person} aria-label={`${row.personName}${place ? ` at ${place}` : ''}`} data-testid="day-log-person">
      <div className={styles.personHead}>
        <h3 className={styles.personName}>{row.personName}</h3>
        <span className={styles.personShift}>{[place, shifts || 'No shift on the schedule'].filter(Boolean).join(' · ')}</span>
      </div>
      <dl className={styles.values}>
        {shown.map((field) => {
          const entry = row.entries.find((candidate) => candidate.fieldId === field.id)
          return (
            <div key={field.id} className={styles.valueRow}>
              <dt>
                {field.label}
                {field.archived && <span className={styles.note}> (archived)</span>}
              </dt>
              <dd>
                {entry ? (
                  <>
                    {formatLogValue(entry.value, business.timeZone)}
                    {entry.updatedByName && <span className={styles.note}> · corrected by {entry.updatedByName}</span>}
                  </>
                ) : (
                  <span className={styles.missing}>{field.required ? 'Missing' : 'Not filled in'}</span>
                )}
              </dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}
