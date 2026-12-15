import type { Context, MiddlewareHandler } from 'hono'
import { matchedRoutes } from 'hono/route'
import type { Viewer } from '../../shared/api.ts'
import { ACTING_HEADER, roleAtLeast, type Role } from '../../shared/domain.ts'
import type { ModuleId } from '../../shared/modules.ts'
import { refuse, type AppEnv, type BusinessRow } from '../app.ts'
import { database } from '../db/client.ts'
import { DEVICE_ROLE, keepActing, type DeviceSession } from './device.ts'
import { readSession, type Principal } from './session.ts'

/**
 * Who may call a route. Every route declares one with `allow(...)` as its
 * first handler:
 *
 *   router().get('/', allow({ role: 'manager', module: 'schedule' }), async (c) => ...)
 *
 * `guard` reads the declaration before the route runs, and
 * `test/worker/roles.test.ts` reads the same declarations to try every route
 * as every role. A route with no declaration is refused.
 *
 * A shared store device is refused every route that does not name it with
 * `device`, whoever has entered a PIN on it. Every request from a device that
 * changes something must also name, in ACTING_HEADER, the person the page
 * believes is acting, unless the route is `nobodys`. `test/worker/device.test.ts`
 * tries every route as a device.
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
      /**
       * A shared device may call the route too: `read` as it is, `act` only
       * while a person's PIN entry lasts, which a call that changes something
       * then extends. The route reads `c.var.principal`, because a device has
       * no viewer.
       */
      device?: DeviceUse
    }
  /**
   * Only a shared device may call the route, such as to take a PIN. `nobodys`
   * marks a change that is no person's action, entering a PIN or ending a
   * turn, so it need not name the acting person.
   */
  | { deviceOnly: true; module: 'shared_devices'; nobodys?: true }

export type DeviceUse = 'read' | 'act'

type Handler = MiddlewareHandler<AppEnv>

const declarations = new WeakMap<object, Access>()

/** What the guard has put on the context by the time a route with this access runs. */
type Granted<A extends Access> = A extends { public: true }
  ? AppEnv
  : A extends { deviceOnly: true }
    ? AppEnv & { Variables: { principal: Principal; device: DeviceSession; business: BusinessRow } }
    : A extends { device: DeviceUse }
      ? AppEnv & { Variables: { principal: Principal; business: BusinessRow } }
      : A extends { beforeSetup: true }
        ? AppEnv & { Variables: { principal: Principal; viewer: Viewer; business: BusinessRow | null } }
        : AppEnv & { Variables: { principal: Principal; viewer: Viewer; business: BusinessRow } }

export function allow<const A extends Access>(access: A): MiddlewareHandler<Granted<A>> {
  // Fails closed if a router is ever mounted without the guard in front of it.
  const declared: Handler = (c, next) => {
    if (!('public' in access) && !c.get('principal')) throw new Error('A guarded route ran without the guard')
    return next()
  }
  declarations.set(declared, access)
  return declared as unknown as MiddlewareHandler<Granted<A>>
}

export interface Refusal {
  status: 400 | 401 | 403 | 404 | 409
  code: string
  message: string
}

/**
 * The one place that decides whether a person may use a route. It returns
 * the refusal, or null to let the request through.
 */
export function requireRole(
  access: Exclude<Access, { public: true } | { deviceOnly: true }>,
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

type Guarded = Exclude<Access, { public: true }>

/** A person's own session on a route: the role rules, and no route meant for a shared device. */
function personRefusal(access: Guarded, viewer: Viewer | null, business: BusinessRow | null): Refusal | null {
  if (!('deviceOnly' in access)) return requireRole(access, viewer, business)
  return (
    requireRole({ role: 'staff', module: access.module }, viewer, business) ?? {
      status: 403,
      code: 'device_only',
      message: 'This works only on a shared store device.',
    }
  )
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** What a device's request says about itself: its method, and the person its page names in ACTING_HEADER, if any. */
export interface DeviceRequest {
  method: string
  claimed: string | undefined
}

/**
 * The one place that decides what a shared device may do. A route that does
 * not name devices is refused before anything else is said about it.
 *
 * The person a change is recorded under comes only from the device's row. The
 * header never chooses them; it lets the Worker refuse a change the page made
 * for one person that arrives during someone else's turn, or after it ended.
 */
export function deviceRefusal(access: Guarded, device: DeviceSession, business: Pick<BusinessRow, 'modules'>, request: DeviceRequest): Refusal | null {
  if (!('deviceOnly' in access)) {
    if (!access.device) {
      return { status: 403, code: 'device_forbidden', message: 'A shared device cannot open this. Use your own phone or computer.' }
    }
    if (access.module && !business.modules.includes(access.module)) {
      return { status: 404, code: 'module_off', message: 'This part of the app is switched off.' }
    }
    if (!roleAtLeast(DEVICE_ROLE, access.role)) return { status: 403, code: 'forbidden', message: 'Your role does not allow this.' }
  }
  const nobodys = 'deviceOnly' in access && access.nobodys === true
  if (!SAFE_METHODS.has(request.method) && request.claimed === undefined && !nobodys) {
    return { status: 400, code: 'acting_required', message: 'This device did not say who this is for, so it was not saved.' }
  }
  if ('device' in access && access.device === 'act' && !device.acting) {
    return { status: 403, code: 'pin_required', message: 'Enter your PIN to do this.' }
  }
  if (request.claimed !== undefined && request.claimed !== device.acting?.personId) {
    return { status: 409, code: 'acting_changed', message: 'Someone else is using this device now, so this was not saved.' }
  }
  return null
}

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

  const { principal, business } = await readSession(c)
  const refusal =
    principal?.kind === 'device' && business
      ? deviceRefusal(access, principal.device, business, { method: c.req.method, claimed: c.req.header(ACTING_HEADER) })
      : personRefusal(access, principal?.kind === 'person' ? principal.viewer : null, business)
  if (refusal || !principal) return refuse(c, refusal?.status ?? 401, refusal?.code ?? 'signed_out', refusal?.message ?? '')

  c.set('principal', principal)
  c.set('business', business)
  if (principal.kind === 'person') {
    c.set('viewer', principal.viewer)
  } else {
    // A read is not an action: a page refreshing on its own must not keep a person's PIN entry alive.
    if ('device' in access && access.device === 'act' && !SAFE_METHODS.has(c.req.method)) {
      principal.device.actingUntil = await keepActing(database(c.env), principal.device)
    }
    c.set('device', principal.device)
  }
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
