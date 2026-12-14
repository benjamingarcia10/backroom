import type { Context } from 'hono'
import { tradeDecisionSchema, tradeOfferSchema } from '../../shared/schemas.ts'
import { refuse, router } from '../app.ts'
import { allow } from '../auth/guard.ts'
import { database } from '../db/client.ts'
import { acceptTrade, decideTrade, freeCoworkers, listTrades, offerShift, tradeCount, type TradeRefusal } from '../schedule/trade.ts'
import { body } from '../validate.ts'

const staff = allow({ role: 'staff', module: 'trades' })
const manager = allow({ role: 'manager', module: 'trades' })

const refusal = (c: Context, { status, code, message, fields, conflicts }: TradeRefusal) => refuse(c, status, code, message, fields, conflicts)

export const trades = router()
  .get('/', staff, async (c) => c.json(await listTrades(database(c.env), c.var.viewer, c.var.business.timeZone, new Date())))
  .get('/count', staff, async (c) => c.json({ count: await tradeCount(database(c.env), c.var.viewer, c.var.business.timeZone, new Date()) }))
  .get('/shifts/:id/coworkers', staff, async (c) => {
    const outcome = await freeCoworkers(database(c.env), c.var.viewer, c.req.param('id'), c.var.business.timeZone, new Date())
    return outcome.ok ? c.json(outcome.value) : refusal(c, outcome.refusal)
  })

  .post('/', staff, body(tradeOfferSchema), async (c) => {
    const outcome = await offerShift(database(c.env), c.var.viewer, c.req.valid('json'), c.var.business.timeZone, new Date())
    return outcome.ok ? c.json(outcome.value, 201) : refusal(c, outcome.refusal)
  })
  .post('/:id/accept', staff, async (c) => {
    const outcome = await acceptTrade(database(c.env), c.var.viewer, c.req.param('id'), c.var.business.timeZone, new Date())
    return outcome.ok ? c.json(outcome.value) : refusal(c, outcome.refusal)
  })
  .post('/:id/approve', manager, body(tradeDecisionSchema), async (c) => {
    const outcome = await decideTrade(database(c.env), c.var.viewer, c.req.param('id'), 'approve', c.req.valid('json'), c.var.business.timeZone, new Date())
    return outcome.ok ? c.json(outcome.value) : refusal(c, outcome.refusal)
  })
  .post('/:id/decline', staff, body(tradeDecisionSchema), async (c) => {
    const outcome = await decideTrade(database(c.env), c.var.viewer, c.req.param('id'), 'decline', c.req.valid('json'), c.var.business.timeZone, new Date())
    return outcome.ok ? c.json(outcome.value) : refusal(c, outcome.refusal)
  })
  .post('/:id/cancel', staff, async (c) => {
    const outcome = await decideTrade(database(c.env), c.var.viewer, c.req.param('id'), 'cancel', { note: null, override: false }, c.var.business.timeZone, new Date())
    return outcome.ok ? c.json(outcome.value) : refusal(c, outcome.refusal)
  })
