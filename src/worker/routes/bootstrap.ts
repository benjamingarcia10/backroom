import type { BootstrapResponse, BusinessSummary, DeviceSummary, Viewer } from '../../shared/api.ts'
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

/** What bootstrap says about whoever is looking, apart from who holds a shared device's PIN, which changes every turn. */
export type Looker = Viewer | Omit<DeviceSummary, 'acting'> | null

/**
 * A short mark of what a page reads from bootstrap. It changes when the
 * business's settings or modules change, or the person's name or role does.
 * FNV-1a over the JSON: cheap, and a page only compares two marks.
 */
export function bootstrapVersion(setup: boolean, business: BusinessSummary | null, looker: Looker): string {
  const text = JSON.stringify([setup, business, looker])
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

export const bootstrap = router().get('/', allow({ public: true }), async (c) => {
  const { principal, business } = await readSession(c)
  const device = principal?.kind === 'device' ? principal.device : null
  const viewer = principal?.kind === 'person' ? principal.viewer : null
  const summary = principal && business ? businessSummary(business, device !== null) : null
  const place = device && { name: device.name, locationId: device.locationId, locationName: device.locationName }
  const body: BootstrapResponse = {
    setup: business !== null,
    businessName: business?.name ?? null,
    viewer,
    business: summary,
    device: device && place && { ...place, acting: actingPersonOf(device) },
    version: bootstrapVersion(business !== null, summary, viewer ?? place),
  }
  return c.json(body)
})
