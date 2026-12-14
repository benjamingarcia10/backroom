import { Hono, type Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { ApiError, Viewer } from '../shared/api.ts'
import type { Conflict } from '../shared/conflicts.ts'
import type { DeviceSession } from './auth/device.ts'
import type { Principal } from './auth/session.ts'
import type { business } from './db/schema.ts'

export type BusinessRow = typeof business.$inferSelect

export interface AppEnv {
  Bindings: Env
  Variables: {
    /** Set by the guard for every route that is not public. `allow(...)` narrows both for the route. */
    viewer?: Viewer
    business?: BusinessRow | null
    /** Who is asking. Set by the guard for every route that is not public. */
    principal?: Principal
    /** Set instead of `viewer` when a shared store device is asking. */
    device?: DeviceSession
  }
}

export function router() {
  return new Hono<AppEnv>()
}

/** The one shape every refusal takes. */
export function refuse(
  c: Context,
  status: ContentfulStatusCode,
  code: string,
  message: string,
  fields?: Record<string, string>,
  conflicts?: Conflict[],
) {
  const body: ApiError = { error: { code, message, ...(fields && { fields }), ...(conflicts && { conflicts }) } }
  return c.json(body, status)
}
