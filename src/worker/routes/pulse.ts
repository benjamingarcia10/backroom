import { router } from '../app.ts'
import { allow } from '../auth/guard.ts'
import { readPulse } from '../pulse.ts'

/** Polled by every open page, a shared device's too. It only reads. */
export const pulse = router().get('/', allow({ role: 'staff', device: 'read' }), async (c) => c.json(await readPulse(c.env, c.var.principal, c.var.business)))
