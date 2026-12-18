import { useState } from 'react'
import { ChartColumn, NotebookPen } from 'lucide-react'
import { Link, useLocation, useNavigate } from 'react-router'
import type { LogFieldView, LogTrendPoint } from '../../../shared/api.ts'
import { roleAtLeast } from '../../../shared/domain.ts'
import { TREND_DAYS } from '../../../shared/log.ts'
import { fieldErrors, logTrendQuerySchema } from '../../../shared/schemas.ts'
import { addDays, formatDate, todayIn } from '../../../shared/time.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { Button, Card, EmptyState, Field, Input, PageHeader, SegmentedControl, Select, Skeleton } from '../../ui/index.ts'
import NotFoundPage from '../NotFoundPage.tsx'
import { LogFieldsCard } from '../Settings/LogFields.tsx'
import { useLogFields, useLogTrend } from './data.ts'
import { formatNumber } from './format.ts'
import styles from './Log.module.css'
import { TrendChart } from './TrendChart.tsx'

type View = 'trend' | 'fields'

/** The shift log for managers: a number field's trend over a range of days, and the fields themselves. */
export default function LogPage() {
  const { business, viewer } = useSession()
  const location = useLocation()
  const navigate = useNavigate()
  const view: View = location.pathname.replace(/\/$/, '').endsWith('/fields') ? 'fields' : 'trend'
  const today = todayIn(business.timeZone)

  if (!roleAtLeast(viewer.role, 'manager')) return <NotFoundPage />

  return (
    <>
      <PageHeader
        title="Shift log"
        description="What staff record on each shift, across days."
        actions={
          <Button variant="secondary" onClick={() => void navigate(`/day/${today}`)}>
            Today’s log
          </Button>
        }
      />
      <div className={styles.page}>
        <SegmentedControl<View>
          label="Show"
          options={[
            { value: 'trend', label: 'Trend' },
            { value: 'fields', label: 'Fields' },
          ]}
          value={view}
          onChange={(next) => void navigate(next === 'fields' ? '/log/fields' : '/log')}
        />
        {view === 'fields' ? <LogFieldsCard /> : <Trend today={today} />}
      </div>
    </>
  )
}

function Trend({ today }: { today: string }) {
  const fields = useLogFields()
  const numbers = fields.data?.fields.filter((field) => field.kind === 'number') ?? []
  const [chosen, setChosen] = useState<string | null>(null)
  const [from, setFrom] = useState(addDays(today, -(TREND_DAYS - 1)))
  const [to, setTo] = useState(today)
  const field = numbers.find((candidate) => candidate.id === chosen) ?? numbers[0]
  const parsed = field ? logTrendQuerySchema.safeParse({ fieldId: field.id, from, to }) : null
  const rangeErrors = parsed && !parsed.success ? fieldErrors(parsed.error) : {}
  const trend = useLogTrend(parsed?.success ? parsed.data : null)

  if (fields.isPending) return <Skeleton height="18rem" />
  if (fields.isError) {
    return (
      <Card>
        <EmptyState title="The fields could not load" action={<Button onClick={() => void fields.refetch()}>Try again</Button>}>
          Check your connection, then try again.
        </EmptyState>
      </Card>
    )
  }
  if (!field) {
    return (
      <Card>
        <EmptyState icon={<NotebookPen />} title="No number fields yet" action={<Link to="/log/fields">Add a field</Link>}>
          A number field, such as a count, shows here as a trend over the days it was filled in.
        </EmptyState>
      </Card>
    )
  }

  return (
    <Card title={`${field.label}${field.archived ? ' (archived)' : ''}`} description="The total of every entry each day." data-testid="log-trend">
      <div className={styles.chartWrap}>
        <div className={styles.controls}>
          {numbers.length > 1 && (
            <Field label="Field">
              <Select name="field" value={field.id} onChange={(event) => setChosen(event.target.value)}>
                {numbers.map((option: LogFieldView) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                    {option.archived ? ' (archived)' : ''}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="From" error={rangeErrors.from}>
            <Input type="date" name="from" value={from} max={to} onChange={(event) => setFrom(event.target.value)} />
          </Field>
          <Field label="To" error={rangeErrors.to}>
            <Input type="date" name="to" value={to} min={from} onChange={(event) => setTo(event.target.value)} />
          </Field>
        </div>
        {!parsed?.success ? null : trend.isPending ? (
          <Skeleton height="15rem" />
        ) : trend.isError ? (
          <EmptyState title="The trend could not load" action={<Button onClick={() => void trend.refetch()}>Try again</Button>}>
            Check your connection, then try again.
          </EmptyState>
        ) : trend.data.points.length === 0 ? (
          <EmptyState icon={<ChartColumn />} title="Nothing recorded in these days">
            Values show here once staff fill in {field.label} on their shifts.
          </EmptyState>
        ) : (
          <>
            <Summary points={trend.data.points} />
            <TrendChart points={trend.data.points} from={trend.data.from} to={trend.data.to} valueLabel={field.label} />
            <details className={styles.details}>
              <summary>Show each day’s numbers</summary>
              <div className={styles.tableScroll}>
                <table className={styles.table}>
                  <caption className="visually-hidden">{field.label}, daily totals</caption>
                  <thead>
                    <tr>
                      <th scope="col">Day</th>
                      <th scope="col">Total</th>
                      <th scope="col">Entries</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trend.data.points.map((point) => (
                      <tr key={point.date} data-testid="trend-row">
                        <th scope="row">
                          <Link to={`/day/${point.date}`}>{formatDate(point.date, 'medium')}</Link>
                        </th>
                        <td>{formatNumber(point.total)}</td>
                        <td>{point.entries}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </>
        )}
      </div>
    </Card>
  )
}

function Summary({ points }: { points: LogTrendPoint[] }) {
  const total = points.reduce((sum, point) => sum + point.total, 0)
  return (
    <dl className={styles.summary}>
      <div>
        <dt>Total</dt>
        <dd>{formatNumber(total)}</dd>
      </div>
      <div>
        <dt>Average per day logged</dt>
        <dd>{formatNumber(Math.round((total / points.length) * 10) / 10)}</dd>
      </div>
      <div>
        <dt>Days logged</dt>
        <dd>{points.length}</dd>
      </div>
    </dl>
  )
}
