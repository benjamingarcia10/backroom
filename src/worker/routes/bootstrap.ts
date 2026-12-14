import type { BootstrapResponse } from '../../shared/api.ts'
import { isModuleId } from '../../shared/domain.ts'
import { router } from '../app.ts'
import { database } from '../db/client.ts'
import { business } from '../db/schema.ts'

export const bootstrap = router().get('/', async (c) => {
  const row = await database(c.env).select().from(business).get()
  const body: BootstrapResponse = {
    business: row
      ? {
          name: row.name,
          timeZone: row.timeZone,
          weekStart: row.weekStart,
          payPeriod: row.payPeriod,
          modules: row.modules.filter(isModuleId),
        }
      : null,
    viewer: null,
  }
  return c.json(body)
})
