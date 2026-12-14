import type { PinStatusResponse } from '../../shared/api.ts'
import { pinSchema } from '../../shared/schemas.ts'
import { refuse, router } from '../app.ts'
import { allow } from '../auth/guard.ts'
import { clearPin, hasPin, setPin } from '../auth/pin.ts'
import { database } from '../db/client.ts'
import { body } from '../validate.ts'

/** A person's own PIN for shared devices, set from their own session. Nobody sets another person's PIN. */
const self = allow({ role: 'staff', module: 'shared_devices' })

export const pin = router()
  .get('/', self, async (c) => {
    const response: PinStatusResponse = { set: await hasPin(database(c.env), c.var.viewer.personId) }
    return c.json(response)
  })
  .put('/', self, body(pinSchema), async (c) => {
    const outcome = await setPin(database(c.env), c.env, c.var.viewer.personId, c.req.valid('json').pin)
    if (!outcome.ok) return refuse(c, outcome.refusal.status, outcome.refusal.code, outcome.refusal.message, outcome.refusal.fields)
    const response: PinStatusResponse = { set: true }
    return c.json(response)
  })
  .delete('/', self, async (c) => {
    await clearPin(database(c.env), c.var.viewer.personId)
    const response: PinStatusResponse = { set: false }
    return c.json(response)
  })
