import type { Viewer } from '../../shared/api.ts'

/**
 * The person an action is recorded under, such as who ticked a checklist
 * item. Today it is the signed-in viewer. On a shared tablet the device is
 * signed in and the person is chosen by PIN, so this is the one place that
 * changes then. A handler that records who did something reads this, never
 * `c.var.viewer` directly.
 */
export function actingPerson(c: { var: { viewer: Viewer } }): Viewer {
  return c.var.viewer
}
