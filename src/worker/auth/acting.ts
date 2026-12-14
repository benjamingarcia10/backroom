import type { Viewer } from '../../shared/api.ts'
import { DEVICE_ROLE } from './device.ts'
import type { Principal } from './session.ts'

/**
 * The person an action is recorded under, and the shared device it was taken
 * on, if any. `role` is the role the action is taken with: on a device it is
 * DEVICE_ROLE, whatever the person's own role.
 */
export interface Actor extends Viewer {
  device?: { id: string; locationId: string }
}

/**
 * The person an action is recorded under, such as who ticked a checklist
 * item, with the role every rule about a record must judge them by. On a
 * personal session it is the signed-in viewer. On a shared device it is
 * whoever entered their PIN within the last minute, which the guard makes
 * sure of for a route declared with `device: 'act'`, with the device's role.
 * A handler that records who did something, or asks whether they may, reads
 * this, never `c.var.viewer` directly.
 */
export function actingPerson(c: { var: { principal: Principal } }): Actor {
  const { principal } = c.var
  if (principal.kind === 'person') return principal.viewer
  const { acting, id, locationId } = principal.device
  if (!acting) throw new Error('A route recorded an action on a shared device without a PIN entry')
  return { ...acting, role: DEVICE_ROLE, device: { id, locationId } }
}
