import type { BootstrapResponse, BusinessSummary } from '../../shared/api.ts'
import { isModuleId } from '../../shared/modules.ts'
import { router, type BusinessRow } from '../app.ts'
import { allow } from '../auth/guard.ts'
import { readSession } from '../auth/session.ts'

export function businessSummary(row: BusinessRow): BusinessSummary {
  return {
    name: row.name,
    timeZone: row.timeZone,
    weekStart: row.weekStart,
    payPeriod: row.payPeriod,
    payPeriodAnchor: row.payPeriodAnchor,
    modules: row.modules.filter(isModuleId),
  }
}

export const bootstrap = router().get('/', allow({ public: true }), async (c) => {
  const { viewer, business } = await readSession(c)
  const body: BootstrapResponse = {
    setup: business !== null,
    businessName: business?.name ?? null,
    viewer,
    business: viewer && business ? businessSummary(business) : null,
  }
  return c.json(body)
})
