import type { Context } from 'hono'
import type { MyShiftsResponse, ShiftSaved } from '../../shared/api.ts'
import { roleAtLeast } from '../../shared/domain.ts'
import { myShiftsQuerySchema, shiftSchema, shiftUpdateSchema, shiftVersionSchema, weekRefSchema } from '../../shared/schemas.ts'
import { isIsoDate, todayIn, weekStartOf } from '../../shared/time.ts'
import { refuse, router } from '../app.ts'
import { allow } from '../auth/guard.ts'
import { database } from '../db/client.ts'
import { loadWeek, publishedShifts } from '../schedule/read.ts'
import { copyWeek, createShift, publishWeek, removeShift, updateShift, type Refusal } from '../schedule/shifts.ts'
import { body, query } from '../validate.ts'

const staff = allow({ role: 'staff', module: 'schedule' })
const manager = allow({ role: 'manager', module: 'schedule' })
const onDevice = allow({ role: 'staff', module: 'schedule', device: 'read' })

const refusal = (c: Context, { status, code, message, fields, conflicts }: Refusal) => refuse(c, status, code, message, fields, conflicts)

/** Enough for a quarter of a year of shifts for one person, which is more than "my shifts" shows. */
const MY_SHIFTS_LIMIT = 200

export const schedule = router()
  .get('/week', onDevice, async (c) => {
    const locationId = c.req.query('location')
    const date = c.req.query('date')
    if (!locationId || !isIsoDate(date)) return refuse(c, 400, 'invalid', 'Name a location and a date in the week.')
    const { principal } = c.var
    if (principal.kind === 'device' && principal.device.locationId !== locationId) {
      return refuse(c, 403, 'device_forbidden', 'A shared device shows only its own location.')
    }
    const week = await loadWeek(database(c.env), {
      locationId,
      weekStart: weekStartOf(date, c.var.business.weekStart),
      manages: principal.kind === 'person' && roleAtLeast(principal.viewer.role, 'manager'),
    })
    if (!week) return refuse(c, 404, 'not_found', 'That location no longer exists.')
    return c.json(week)
  })

  .get('/mine', staff, query(myShiftsQuerySchema), async (c) => {
    const asked = c.req.valid('query')
    const from = asked.from ?? todayIn(c.var.business.timeZone)
    const response: MyShiftsResponse = {
      from,
      shifts: await publishedShifts(database(c.env), { from, to: asked.to, personId: c.var.viewer.personId, limit: MY_SHIFTS_LIMIT }),
    }
    return c.json(response)
  })

  .post('/shifts', manager, body(shiftSchema), async (c) => {
    const outcome = await createShift(database(c.env), c.var.viewer, c.var.business, c.req.valid('json'))
    if (!outcome.ok) return refusal(c, outcome.refusal)
    const response: ShiftSaved = { shift: outcome.value }
    return c.json(response, 201)
  })
  .put('/shifts/:id', manager, body(shiftUpdateSchema), async (c) => {
    const outcome = await updateShift(database(c.env), c.var.viewer, c.req.param('id'), c.req.valid('json'))
    if (!outcome.ok) return refusal(c, outcome.refusal)
    const response: ShiftSaved = { shift: outcome.value }
    return c.json(response)
  })
  .delete('/shifts/:id', manager, query(shiftVersionSchema), async (c) => {
    const outcome = await removeShift(database(c.env), c.var.viewer, c.req.param('id'), c.req.valid('query').version)
    return outcome.ok ? c.json({ ok: true }) : refusal(c, outcome.refusal)
  })

  .post('/weeks/publish', manager, body(weekRefSchema), async (c) => {
    const outcome = await publishWeek(database(c.env), c.var.viewer, c.var.business, c.req.valid('json'))
    return outcome.ok ? c.json(outcome.value) : refusal(c, outcome.refusal)
  })
  .post('/weeks/copy', manager, body(weekRefSchema), async (c) => {
    const outcome = await copyWeek(database(c.env), c.var.viewer, c.var.business, c.req.valid('json'))
    return outcome.ok ? c.json(outcome.value) : refusal(c, outcome.refusal)
  })
