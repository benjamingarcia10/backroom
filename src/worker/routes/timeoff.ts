import type { Context } from 'hono'
import type { MyTimeOffResponse } from '../../shared/api.ts'
import { timeOffDecisionSchema, timeOffRequestSchema } from '../../shared/schemas.ts'
import { todayIn } from '../../shared/time.ts'
import { refuse, router } from '../app.ts'
import { allow } from '../auth/guard.ts'
import { database } from '../db/client.ts'
import { decideTimeOff, myTimeOff, requestTimeOff, teamTimeOff, type TimeOffRefusal } from '../schedule/timeoff.ts'
import { body } from '../validate.ts'

const staff = allow({ role: 'staff', module: 'time_off' })
const manager = allow({ role: 'manager', module: 'time_off' })

const refusal = (c: Context, { status, code, message, fields }: TimeOffRefusal) => refuse(c, status, code, message, fields)

export const timeoff = router()
  .get('/mine', staff, async (c) => {
    const response: MyTimeOffResponse = {
      today: todayIn(c.var.business.timeZone),
      requests: await myTimeOff(database(c.env), c.var.viewer.personId),
    }
    return c.json(response)
  })
  .get('/team', manager, async (c) => c.json(await teamTimeOff(database(c.env), c.var.viewer, todayIn(c.var.business.timeZone))))

  .post('/', staff, body(timeOffRequestSchema), async (c) => {
    const outcome = await requestTimeOff(database(c.env), c.var.viewer, todayIn(c.var.business.timeZone), c.req.valid('json'))
    return outcome.ok ? c.json(outcome.value, 201) : refusal(c, outcome.refusal)
  })
  .post('/:id/approve', manager, body(timeOffDecisionSchema), async (c) => {
    const outcome = await decideTimeOff(database(c.env), c.var.viewer, todayIn(c.var.business.timeZone), c.req.param('id'), 'approve', c.req.valid('json').note)
    return outcome.ok ? c.json(outcome.value) : refusal(c, outcome.refusal)
  })
  .post('/:id/decline', manager, body(timeOffDecisionSchema), async (c) => {
    const outcome = await decideTimeOff(database(c.env), c.var.viewer, todayIn(c.var.business.timeZone), c.req.param('id'), 'decline', c.req.valid('json').note)
    return outcome.ok ? c.json(outcome.value) : refusal(c, outcome.refusal)
  })
  .post('/:id/cancel', staff, async (c) => {
    const outcome = await decideTimeOff(database(c.env), c.var.viewer, todayIn(c.var.business.timeZone), c.req.param('id'), 'cancel')
    return outcome.ok ? c.json(outcome.value) : refusal(c, outcome.refusal)
  })
