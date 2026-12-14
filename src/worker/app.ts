import { Hono, type Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { ApiError, Viewer } from '../shared/api.ts'
import type { business } from './db/schema.ts'

export type BusinessRow = typeof business.$inferSelect

export interface AppEnv {
  Bindings: Env
  Variables: {
    /** Set by the guard for every route that is not public. `allow(...)` narrows both for the route. */
    viewer?: Viewer
    business?: BusinessRow | null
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
) {
  const body: ApiError = { error: fields ? { code, message, fields } : { code, message } }
  return c.json(body, status)
}
