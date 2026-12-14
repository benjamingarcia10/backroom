import type { Context, MiddlewareHandler } from 'hono'
import { matchedRoutes } from 'hono/route'
import type { Viewer } from '../../shared/api.ts'
import { roleAtLeast, type Role } from '../../shared/domain.ts'
import type { ModuleId } from '../../shared/modules.ts'
import { refuse, type AppEnv, type BusinessRow } from '../app.ts'
import { readSession } from './session.ts'

/**
 * Who may call a route. Every route declares one with `allow(...)` as its
 * first handler:
 *
 *   router().get('/', allow({ role: 'manager', module: 'schedule' }), async (c) => ...)
 *
 * `guard` reads the declaration before the route runs, and
 * `test/worker/roles.test.ts` reads the same declarations to try every route
 * as every role. A route with no declaration is refused.
 */
export type Access =
  /** Anyone, signed in or not, before or after setup. The route gets no viewer. */
  | { public: true }
  | {
      /** The lowest role that may call the route. */
      role: Role
      /** The route answers 404 while the business has this module switched off. */
      module?: ModuleId
      /** Set on the few routes that must work before the setup wizard has run. */
      beforeSetup?: true
    }

type Handler = MiddlewareHandler<AppEnv>

const declarations = new WeakMap<object, Access>()

/** What the guard has put on the context by the time a route with this access runs. */
type Granted<A extends Access> = A extends { public: true }
  ? AppEnv
  : A extends { beforeSetup: true }
    ? AppEnv & { Variables: { viewer: Viewer; business: BusinessRow | null } }
    : AppEnv & { Variables: { viewer: Viewer; business: BusinessRow } }

export function allow<const A extends Access>(access: A): MiddlewareHandler<Granted<A>> {
  // Fails closed if a router is ever mounted without the guard in front of it.
  const declared: Handler = (c, next) => {
    if (!('public' in access) && !c.get('viewer')) throw new Error('A guarded route ran without the guard')
    return next()
  }
  declarations.set(declared, access)
  return declared as unknown as MiddlewareHandler<Granted<A>>
}

export interface Refusal {
  status: 401 | 403 | 404 | 409
  code: string
  message: string
}

/**
 * The one place that decides whether a person may use a route. It returns
 * the refusal, or null to let the request through.
 */
export function requireRole(
  access: Exclude<Access, { public: true }>,
  viewer: Viewer | null,
  business: Pick<BusinessRow, 'modules'> | null,
): Refusal | null {
  if (!viewer) return { status: 401, code: 'signed_out', message: 'Sign in to continue.' }
  if (!business && !access.beforeSetup) {
    return { status: 409, code: 'setup_required', message: 'This business has not been set up yet.' }
  }
  if (access.module && !business?.modules.includes(access.module)) {
    return { status: 404, code: 'module_off', message: 'This part of the app is switched off.' }
  }
  if (!roleAtLeast(viewer.role, access.role)) {
    return { status: 403, code: 'forbidden', message: 'Your role does not allow this.' }
  }
  return null
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * The session cookie rides along on any request a browser sends here, so a
 * request that changes something must prove this app's own page sent it.
 * Browsers set both headers themselves, and a page on another site cannot
 * forge either.
 */
function isCrossSite(c: Context): boolean {
  if (SAFE_METHODS.has(c.req.method)) return false
  const origin = c.req.header('origin')
  if (origin) return origin !== new URL(c.req.url).origin
  return c.req.header('sec-fetch-site') !== 'same-origin'
}

function declaredAccess(c: Context): Access | 'undeclared' | 'no_route' {
  const routes = matchedRoutes(c)
  for (const route of routes) {
    const access = declarations.get(route.handler)
    if (access) return access
  }
  return routes.some((route) => route.method !== 'ALL') ? 'undeclared' : 'no_route'
}

/** Runs before every API route. */
export const guard: Handler = async (c, next) => {
  if (isCrossSite(c)) return refuse(c, 403, 'cross_site', 'This request did not come from the app.')

  const access = declaredAccess(c)
  if (access === 'no_route') return next()
  if (access === 'undeclared') {
    console.error(JSON.stringify({ message: 'route has no allow() declaration', method: c.req.method, path: c.req.path }))
    return refuse(c, 500, 'internal', 'Something went wrong. Try again.')
  }
  if ('public' in access) return next()

  const { viewer, business } = await readSession(c)
  const refusal = requireRole(access, viewer, business)
  if (refusal || !viewer) return refuse(c, refusal?.status ?? 401, refusal?.code ?? 'signed_out', refusal?.message ?? '')
  c.set('viewer', viewer)
  c.set('business', business)
  return next()
}

export interface DeclaredRoute {
  method: string
  path: string
  /** Undefined when the route forgot its `allow(...)`. */
  access: Access | undefined
}

/** Every route of an app with what it declared, for the test that tries each one as each role. */
export function declaredRoutes(app: { routes: ReadonlyArray<{ method: string; path: string; handler: object }> }): DeclaredRoute[] {
  const found = new Map<string, DeclaredRoute>()
  for (const route of app.routes) {
    if (route.method === 'ALL') continue
    const key = `${route.method} ${route.path}`
    const entry = found.get(key) ?? { method: route.method, path: route.path, access: undefined }
    entry.access ??= declarations.get(route.handler)
    found.set(key, entry)
  }
  return [...found.values()]
}
