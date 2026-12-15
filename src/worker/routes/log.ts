import type { Context } from 'hono'
import type { LogEntrySaved, LogFieldSaved, LogFieldsResponse } from '../../shared/api.ts'
import {
  logDayQuerySchema,
  logEntrySchema,
  logFieldArchiveSchema,
  logFieldOrderSchema,
  logFieldSchema,
  logFieldUpdateSchema,
  logStampSchema,
  logTrendQuerySchema,
} from '../../shared/schemas.ts'
import { refuse, router } from '../app.ts'
import { actingPerson } from '../auth/acting.ts'
import { allow } from '../auth/guard.ts'
import { database } from '../db/client.ts'
import { addStamp, loadLogDay, loadLogToday, loadTrend, removeStamp, saveEntry } from '../log/entries.ts'
import { addField, loadFields, reorderFields, setArchived, updateField } from '../log/fields.ts'
import type { Outcome, Refusal } from '../tasks/outcome.ts'
import { body, query } from '../validate.ts'

/** A person's own log. On a shared device it is the log of whoever entered their PIN, with staff rights. */
const ownLog = allow({ role: 'staff', module: 'shift_log', device: 'act' })
const manager = allow({ role: 'manager', module: 'shift_log' })

const refusal = (c: Context, { status, code, message, fields }: Refusal) => refuse(c, status, code, message, fields)

function fieldSaved(c: Context, outcome: Outcome<LogFieldSaved['field']>, status: 200 | 201 = 200) {
  if (!outcome.ok) return refusal(c, outcome.refusal)
  const response: LogFieldSaved = { field: outcome.value }
  return c.json(response, status)
}

function entrySaved(c: Context, outcome: Outcome<LogEntrySaved['entry']>) {
  if (!outcome.ok) return refusal(c, outcome.refusal)
  const response: LogEntrySaved = { entry: outcome.value }
  return c.json(response)
}

export const log = router()
  .get('/today', ownLog, async (c) => c.json(await loadLogToday(database(c.env), actingPerson(c), c.var.business.timeZone)))
  .get('/day', manager, query(logDayQuerySchema), async (c) => c.json(await loadLogDay(database(c.env), c.req.valid('query').date)))
  .get('/trend', manager, query(logTrendQuerySchema), async (c) => {
    const outcome = await loadTrend(database(c.env), c.req.valid('query'))
    return outcome.ok ? c.json(outcome.value) : refusal(c, outcome.refusal)
  })

  .put('/entries', ownLog, body(logEntrySchema), async (c) => {
    return entrySaved(c, await saveEntry(database(c.env), actingPerson(c), { now: new Date(), timeZone: c.var.business.timeZone }, c.req.valid('json')))
  })
  .post('/stamps', ownLog, body(logStampSchema), async (c) => {
    return entrySaved(c, await addStamp(database(c.env), actingPerson(c), { now: new Date(), timeZone: c.var.business.timeZone }, c.req.valid('json')))
  })
  .delete('/stamps', ownLog, body(logStampSchema), async (c) => {
    return entrySaved(c, await removeStamp(database(c.env), actingPerson(c), { now: new Date(), timeZone: c.var.business.timeZone }, c.req.valid('json')))
  })

  .get('/fields', manager, async (c) => {
    const response: LogFieldsResponse = { fields: await loadFields(database(c.env)) }
    return c.json(response)
  })
  .post('/fields', manager, body(logFieldSchema), async (c) => {
    return fieldSaved(c, await addField(database(c.env), c.var.viewer, c.req.valid('json')), 201)
  })
  .put('/fields/:id', manager, body(logFieldUpdateSchema), async (c) => {
    return fieldSaved(c, await updateField(database(c.env), c.var.viewer, c.req.param('id'), c.req.valid('json')))
  })
  .put('/fields/:id/archived', manager, body(logFieldArchiveSchema), async (c) => {
    return fieldSaved(c, await setArchived(database(c.env), c.var.viewer, c.req.param('id'), c.req.valid('json').archived))
  })
  .put('/field-order', manager, body(logFieldOrderSchema), async (c) => {
    const response: LogFieldsResponse = { fields: await reorderFields(database(c.env), c.var.viewer, c.req.valid('json').ids) }
    return c.json(response)
  })
