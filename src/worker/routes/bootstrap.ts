import type { BootstrapResponse, BusinessSummary } from '../../shared/api.ts'
import { DEVICE_MODULES, isModuleId } from '../../shared/modules.ts'
import { router, type BusinessRow } from '../app.ts'
import { actingPersonOf } from '../auth/device.ts'
import { allow } from '../auth/guard.ts'
import { readSession } from '../auth/session.ts'

export function businessSummary(row: BusinessRow, onDevice = false): BusinessSummary {
  return {
    name: row.name,
    timeZone: row.timeZone,
    weekStart: row.weekStart,
    payPeriod: row.payPeriod,
    payPeriodAnchor: row.payPeriodAnchor,
    modules: row.modules.filter((id) => isModuleId(id) && (!onDevice || DEVICE_MODULES.includes(id))),
  }
}

export const bootstrap = router().get('/', allow({ public: true }), async (c) => {
  const { principal, business } = await readSession(c)
  const device = principal?.kind === 'device' ? principal.device : null
  const body: BootstrapResponse = {
    setup: business !== null,
    businessName: business?.name ?? null,
    viewer: principal?.kind === 'person' ? principal.viewer : null,
    business: principal && business ? businessSummary(business, device !== null) : null,
    device: device && {
      name: device.name,
      locationId: device.locationId,
      locationName: device.locationName,
      acting: actingPersonOf(device),
    },
  }
  return c.json(body)
})
