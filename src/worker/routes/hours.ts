import type { Context } from 'hono'
import type { Viewer } from '../../shared/api.ts'
import { canSeeHoursOf, roleAtLeast } from '../../shared/domain.ts'
import { payPeriodContaining } from '../../shared/payPeriod.ts'
import { hoursQuerySchema, type HoursQueryInput } from '../../shared/schemas.ts'
import { todayIn } from '../../shared/time.ts'
import { refuse, router, type BusinessRow } from '../app.ts'
import { allow } from '../auth/guard.ts'
import { database } from '../db/client.ts'
import { hoursReport, type HoursQuery, type HoursResult } from '../schedule/hours.ts'
import { hoursCsv, hoursCsvName } from '../schedule/hoursCsv.ts'
import type { Outcome } from '../schedule/shifts.ts'
import { query } from '../validate.ts'

const staff = allow({ role: 'staff', module: 'hours' })
const manager = allow({ role: 'manager', module: 'hours' })
const parsed = query(hoursQuerySchema)

/**
 * The period that holds `date` (today when left out), at `location` (every
 * location when left out), for `person` (everyone a manager may see when left
 * out). The report refuses a location or a person that does not exist.
 */
async function read(c: Context, viewer: Viewer, business: BusinessRow, asked: HoursQueryInput): Promise<Outcome<HoursResult> | null> {
  const manages = roleAtLeast(viewer.role, 'manager')
  const personId = asked.person ?? (manages ? undefined : viewer.personId)
  if (personId && !canSeeHoursOf(viewer, personId)) return null
  const hoursQuery: HoursQuery = {
    period: payPeriodContaining(asked.date ?? todayIn(business.timeZone), business),
    locationId: asked.location ?? null,
    personId,
    includeDrafts: manages,
  }
  return hoursReport(database(c.env), hoursQuery, business.timeZone)
}

function answer(c: Context, outcome: Outcome<HoursResult> | null, send: (result: HoursResult) => Response) {
  if (!outcome) return refuse(c, 403, 'forbidden', 'You can see your own hours only.')
  if (!outcome.ok) return refuse(c, outcome.refusal.status, outcome.refusal.code, outcome.refusal.message)
  return send(outcome.value)
}

export const hours = router()
  .get('/', staff, parsed, async (c) => {
    const outcome = await read(c, c.var.viewer, c.var.business, c.req.valid('query'))
    return answer(c, outcome, ({ report }) => c.json(report))
  })

  .get('/export', manager, parsed, async (c) => {
    const outcome = await read(c, c.var.viewer, c.var.business, c.req.valid('query'))
    return answer(c, outcome, ({ report, locationNames }) =>
      c.body(hoursCsv(report, locationNames), 200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${hoursCsvName(report.period)}"`,
        'cache-control': 'no-store',
      }),
    )
  })
