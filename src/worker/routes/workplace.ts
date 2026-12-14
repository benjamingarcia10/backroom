import { todayIn } from '../../shared/time.ts'
import { router } from '../app.ts'
import { allow } from '../auth/guard.ts'
import { database } from '../db/client.ts'
import { loadWorkplace } from '../workplace.ts'

export const workplace = router().get('/', allow({ role: 'staff', device: 'read' }), async (c) => {
  const today = todayIn(c.var.business.timeZone)
  const { principal } = c.var
  const onlyAt = principal.kind === 'device' ? principal.device.locationId : undefined
  return c.json(await loadWorkplace(database(c.env), { specialDaysFrom: today, onlyAt }))
})
