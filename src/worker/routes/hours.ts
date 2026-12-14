import type { Context } from 'hono'
import { canSeeHoursOf, roleAtLeast } from '../../shared/domain.ts'
import { payPeriodContaining } from '../../shared/payPeriod.ts'
import { isIsoDate, todayIn } from '../../shared/time.ts'
import { refuse, router, type AppEnv, type BusinessRow } from '../app.ts'
import type { Viewer } from '../../shared/api.ts'
import { allow } from '../auth/guard.ts'
import { database } from '../db/client.ts'
import { location } from '../db/schema.ts'
import { hoursReport, type HoursQuery } from '../schedule/hours.ts'
import { hoursCsv, hoursCsvName } from '../schedule/hoursCsv.ts'

const staff = allow({ role: 'staff', module: 'hours' })
const manager = allow({ role: 'manager', module: 'hours' })

type Granted = Context<AppEnv & { Variables: { viewer: Viewer; business: BusinessRow } }>

/**
 * The period that holds `date` (today when left out), at `location` (every
 * location when left out), for `person` (everyone a manager may see when
 * left out). Null when the viewer may not see that person's hours.
 */
function hoursQuery(c: Granted): HoursQuery | null {
  const { viewer, business } = c.var
  const asked = c.req.query('date')
  const date = isIsoDate(asked) ? asked : todayIn(business.timeZone)
  const manages = roleAtLeast(viewer.role, 'manager')
  const personId = c.req.query('person') || (manages ? undefined : viewer.personId)
  if (personId && !canSeeHoursOf(viewer, personId)) return null
  return {
    period: payPeriodContaining(date, business),
    locationId: c.req.query('location') || null,
    personId,
    includeDrafts: manages,
  }
}

const forbidden = (c: Context) => refuse(c, 403, 'forbidden', 'You can see your own hours only.')

export const hours = router()
  .get('/', staff, async (c) => {
    const query = hoursQuery(c)
    if (!query) return forbidden(c)
    return c.json(await hoursReport(database(c.env), query, c.var.business.timeZone))
  })

  .get('/export', manager, async (c) => {
    const query = hoursQuery(c)
    if (!query) return forbidden(c)
    const db = database(c.env)
    const [report, places] = await Promise.all([
      hoursReport(db, query, c.var.business.timeZone),
      db.select({ id: location.id, name: location.name }).from(location),
    ])
    return c.body(hoursCsv(report, new Map(places.map((place) => [place.id, place.name]))), 200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${hoursCsvName(query.period)}"`,
      'cache-control': 'no-store',
    })
  })
