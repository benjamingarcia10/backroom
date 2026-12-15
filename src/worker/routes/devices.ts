import type { Context } from 'hono'
import type { DevicePeopleResponse, DevicesResponse, StillActingResponse, UnlockResponse } from '../../shared/api.ts'
import { deviceSchema, unlockSchema } from '../../shared/schemas.ts'
import { refuse, router } from '../app.ts'
import { actingPersonOf, devicePeople, enrolDevice, keepActing, listDevices, lockDevice, revokeDevice, unlockDevice } from '../auth/device.ts'
import { allow } from '../auth/guard.ts'
import { endSession } from '../auth/session.ts'
import { database } from '../db/client.ts'
import type { Refusal } from '../tasks/outcome.ts'
import { body } from '../validate.ts'

const manager = allow({ role: 'manager', module: 'shared_devices' })
const onDevice = allow({ deviceOnly: true, module: 'shared_devices' })
/** Entering a PIN and ending a turn are no person's change, so they need not name the acting person. */
const turnOnDevice = allow({ deviceOnly: true, module: 'shared_devices', nobodys: true })

const refusal = (c: Context, { status, code, message, fields }: Refusal) => refuse(c, status, code, message, fields)

/** Enrolling and revoking shared devices, from a manager's own session. */
export const devices = router()
  .get('/', manager, async (c) => {
    const response: DevicesResponse = { devices: await listDevices(database(c.env)) }
    return c.json(response)
  })
  .post('/', manager, body(deviceSchema), async (c) => {
    const outcome = await enrolDevice(c, database(c.env), c.var.viewer, c.req.valid('json'), () => endSession(c))
    return outcome.ok ? c.json(outcome.value, 201) : refusal(c, outcome.refusal)
  })
  .delete('/:id', manager, async (c) => {
    const outcome = await revokeDevice(database(c.env), c.var.viewer, c.req.param('id'))
    return outcome.ok ? c.json({ ok: true }) : refusal(c, outcome.refusal)
  })

/** What a shared device asks about itself: who may enter a PIN, and the PIN entry. */
export const device = router()
  .get('/people', onDevice, async (c) => {
    const response: DevicePeopleResponse = { people: await devicePeople(database(c.env), c.var.device, c.var.business.timeZone) }
    return c.json(response)
  })
  .post('/unlock', turnOnDevice, body(unlockSchema), async (c) => {
    const outcome = await unlockDevice(database(c.env), c.env, c.var.device, c.req.valid('json'), c.var.business.timeZone)
    if (!outcome.ok) return refusal(c, outcome.refusal)
    const response: UnlockResponse = { acting: outcome.value }
    return c.json(response)
  })
  /** The person is still at it, such as typing a long note, so their PIN entry lasts another PIN_IDLE_SECONDS. */
  .post('/active', onDevice, async (c) => {
    const session = c.var.device
    const response: StillActingResponse = { acting: actingPersonOf({ ...session, actingUntil: await keepActing(database(c.env), session) }) }
    return c.json(response)
  })
  .post('/lock', turnOnDevice, async (c) => {
    await lockDevice(database(c.env), c.var.device)
    return c.json({ ok: true })
  })
