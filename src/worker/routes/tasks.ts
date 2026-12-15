import type { Context } from 'hono'
import type {
  ChecklistItemTicked,
  ChecklistTemplatesResponse,
  RecurringTasksResponse,
  TaskSaved,
} from '../../shared/api.ts'
import { checklistTemplateSchema, doneSchema, recurringTaskSchema, taskSchema } from '../../shared/schemas.ts'
import { isIsoDate, todayIn } from '../../shared/time.ts'
import { refuse, router } from '../app.ts'
import { actingPerson } from '../auth/acting.ts'
import { allow } from '../auth/guard.ts'
import { database } from '../db/client.ts'
import { addTemplate, loadTemplates, removeTemplate, tickItem, updateTemplate } from '../tasks/checklist.ts'
import { loadDay, loadDeviceToday, loadToday } from '../tasks/day.ts'
import type { Refusal } from '../tasks/outcome.ts'
import { addRecurring, addTask, loadRecurring, removeRecurring, removeTask, setTaskDone } from '../tasks/recurring.ts'
import { body } from '../validate.ts'

const manager = allow({ role: 'manager', module: 'tasks' })
const owner = allow({ role: 'owner', module: 'tasks' })
const onDevice = allow({ role: 'staff', module: 'tasks', device: 'read' })
const actsOnDevice = allow({ role: 'staff', module: 'tasks', device: 'act' })

const refusal = (c: Context, { status, code, message, fields }: Refusal) => refuse(c, status, code, message, fields)

export const tasks = router()
  .get('/today', onDevice, async (c) => {
    const { principal } = c.var
    const db = database(c.env)
    const { timeZone } = c.var.business
    return c.json(principal.kind === 'device' ? await loadDeviceToday(db, principal.device, timeZone) : await loadToday(db, principal.viewer, timeZone))
  })
  .get('/day', manager, async (c) => {
    const date = c.req.query('date')
    if (!isIsoDate(date)) return refuse(c, 400, 'invalid', 'Name a day as YYYY-MM-DD.')
    const { timeZone } = c.var.business
    return c.json(await loadDay(database(c.env), { date, viewer: c.var.viewer, timeZone, prepare: date === todayIn(timeZone) }))
  })

  .put('/checklist-items/:id', actsOnDevice, body(doneSchema), async (c) => {
    const clock = { now: new Date(), timeZone: c.var.business.timeZone }
    const outcome = await tickItem(database(c.env), actingPerson(c), clock, c.req.param('id'), c.req.valid('json').done)
    if (!outcome.ok) return refusal(c, outcome.refusal)
    const response: ChecklistItemTicked = { item: outcome.value }
    return c.json(response)
  })

  .get('/checklists', owner, async (c) => {
    const response: ChecklistTemplatesResponse = { templates: await loadTemplates(database(c.env)) }
    return c.json(response)
  })
  .post('/checklists', owner, body(checklistTemplateSchema), async (c) => {
    const outcome = await addTemplate(database(c.env), c.var.viewer, c.req.valid('json'))
    return outcome.ok ? c.json(outcome.value, 201) : refusal(c, outcome.refusal)
  })
  .put('/checklists/:id', owner, body(checklistTemplateSchema), async (c) => {
    const outcome = await updateTemplate(database(c.env), c.var.viewer, c.req.param('id'), c.req.valid('json'))
    return outcome.ok ? c.json(outcome.value) : refusal(c, outcome.refusal)
  })
  .delete('/checklists/:id', owner, async (c) => {
    const outcome = await removeTemplate(database(c.env), c.var.viewer, c.req.param('id'))
    return outcome.ok ? c.json({ ok: true }) : refusal(c, outcome.refusal)
  })

  .get('/recurring', manager, async (c) => {
    const response: RecurringTasksResponse = { recurring: await loadRecurring(database(c.env)) }
    return c.json(response)
  })
  .post('/recurring', manager, body(recurringTaskSchema), async (c) => {
    const outcome = await addRecurring(database(c.env), c.var.viewer, c.req.valid('json'))
    return outcome.ok ? c.json(outcome.value, 201) : refusal(c, outcome.refusal)
  })
  .delete('/recurring/:id', manager, async (c) => {
    const outcome = await removeRecurring(database(c.env), c.var.viewer, c.req.param('id'))
    return outcome.ok ? c.json({ ok: true }) : refusal(c, outcome.refusal)
  })

  .post('/', manager, body(taskSchema), async (c) => {
    const outcome = await addTask(database(c.env), c.var.viewer, c.req.valid('json'))
    if (!outcome.ok) return refusal(c, outcome.refusal)
    const response: TaskSaved = { task: outcome.value }
    return c.json(response, 201)
  })
  .put('/:id', actsOnDevice, body(doneSchema), async (c) => {
    const clock = { now: new Date(), timeZone: c.var.business.timeZone }
    const outcome = await setTaskDone(database(c.env), actingPerson(c), clock, c.req.param('id'), c.req.valid('json').done)
    if (!outcome.ok) return refusal(c, outcome.refusal)
    const response: TaskSaved = { task: outcome.value }
    return c.json(response)
  })
  .delete('/:id', manager, async (c) => {
    const outcome = await removeTask(database(c.env), c.var.viewer, c.req.param('id'))
    return outcome.ok ? c.json({ ok: true }) : refusal(c, outcome.refusal)
  })
