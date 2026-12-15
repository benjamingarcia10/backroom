import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { api } from '../../src/worker/api.ts'
import { declaredRoutes, requireRole, type Access } from '../../src/worker/auth/guard.ts'
import { ROLES, type Role } from '../../src/shared/domain.ts'
import { MODULES } from '../../src/shared/modules.ts'
import { call, codeOf, cookieFor, errorCode, migrate, seedBusiness, type Actor } from './support.ts'

/**
 * Every route the Worker serves, read from the app itself. A route added in
 * a later phase is tried here as every role without anyone listing it.
 */
const routes = declaredRoutes(api)
type Guarded = Exclude<Access, { public: true }>
const guarded = routes.flatMap((route) =>
  route.access && !('public' in route.access) ? [{ ...route, access: route.access as Guarded }] : [],
)

const ACTORS: Actor[] = ['signed_out', ...ROLES]
/** Routes that end at a page by design. Each answers a redirect to a path of the app, never elsewhere. */
const REDIRECTS = new Set(['GET /api/calendar/callback'])
const rank = (role: Role) => ROLES.indexOf(role)
const cookies = new Map<Actor, string | undefined>()

function request(route: { method: string; path: string }, actor: Actor) {
  const path = route.path.replace(/:[A-Za-z]+/g, 'none')
  const sendsBody = !['GET', 'HEAD', 'DELETE'].includes(route.method)
  return call(path, { method: route.method, cookie: cookies.get(actor), body: sendsBody ? {} : undefined })
}

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  for (const actor of ACTORS) cookies.set(actor, await cookieFor(actor))
})

describe('every route', () => {
  it('is found, and there are routes to check', () => {
    expect(routes.length).toBeGreaterThan(15)
    expect(guarded.length).toBeGreaterThan(10)
  })

  it.each(routes)('$method $path declares who may call it', (route) => {
    expect(route.access, 'add allow({ ... }) as the first handler of this route').toBeDefined()
  })

  describe.each(guarded)('$method $path', (route) => {
    it.each(ACTORS)('as %s', async (actor) => {
      const response = await request(route, actor)
      if (actor === 'signed_out') {
        expect(response.status).toBe(401)
      } else if ('deviceOnly' in route.access) {
        expect(response.status).toBe(403)
        expect(await errorCode(response)).toBe('device_only')
      } else if (rank(actor) < rank(route.access.role)) {
        expect(response.status).toBe(403)
        expect(await errorCode(response)).toBe('forbidden')
      } else if (REDIRECTS.has(`${route.method} ${route.path}`)) {
        expect(response.status).toBe(302)
        expect(response.headers.get('location')).toMatch(/^\/(?![/\\])/)
      } else {
        expect([401, 403], `allowed, but answered ${response.status}`).not.toContain(response.status)
        expect(['module_off', 'setup_required']).not.toContain(await codeOf(response))
      }
    })
  })
})

describe('a switched-off module', () => {
  const gated = guarded.filter((route) => route.access.module)

  it.each(gated.length > 0 ? gated : [null])('hides its route from every role: %o', async (route) => {
    // No route belongs to a module until the first module's phase lands.
    if (!route?.access.module) return
    await seedBusiness(MODULES.filter((id) => id !== route.access.module))
    try {
      for (const role of ROLES) {
        const response = await request(route, role)
        expect(response.status, role).toBe(404)
        expect(await errorCode(response), role).toBe('module_off')
      }
      expect((await request(route, 'signed_out')).status).toBe(401)
    } finally {
      await seedBusiness()
    }
  })
})

describe('before setup', () => {
  it('refuses every route that does not say it works before setup', async () => {
    const saved = await env.DB.prepare('SELECT * FROM business').first()
    await env.DB.prepare('DELETE FROM business').run()
    try {
      for (const route of guarded) {
        const response = await request(route, 'owner')
        if ('beforeSetup' in route.access && route.access.beforeSetup) {
          expect(await codeOf(response), `${route.method} ${route.path}`).not.toBe('setup_required')
        } else {
          expect(response.status, `${route.method} ${route.path}`).toBe(409)
          expect(await errorCode(response), `${route.method} ${route.path}`).toBe('setup_required')
        }
      }
    } finally {
      expect(saved).not.toBeNull()
      await seedBusiness()
    }
  })
})

describe('codeOf', () => {
  it('reads the code of a refusal, and nothing from a file', async () => {
    expect(await codeOf(Response.json({ error: { code: 'forbidden', message: 'No.' } }, { status: 403 }))).toBe('forbidden')
    expect(await codeOf(new Response('a,b\r\n', { headers: { 'content-type': 'text/csv' } }))).toBeUndefined()
  })

  it('fails a refusal that is not JSON, so a text or HTML error cannot pass as a file', async () => {
    await expect(codeOf(new Response('Server error', { status: 500, headers: { 'content-type': 'text/plain' } }))).rejects.toThrow()
    await expect(codeOf(new Response('<h1>Not found</h1>', { status: 404, headers: { 'content-type': 'text/html' } }))).rejects.toThrow()
  })

  it('fails a redirect, so a route that wrongly sends a permitted role away cannot pass', async () => {
    await expect(codeOf(new Response(null, { status: 302, headers: { location: '/sign-in' } }))).rejects.toThrow()
  })
})

describe('requireRole', () => {
  const staff = { personId: 'p', email: 'staff@example.com', displayName: 'S', role: 'staff' } as const
  const shop = { modules: ['schedule'] } as const

  it('orders its refusals: signed out, not set up, module off, role too low', () => {
    const access = { role: 'manager', module: 'handbook' } as const
    expect(requireRole(access, null, null)?.status).toBe(401)
    expect(requireRole(access, staff, null)?.code).toBe('setup_required')
    expect(requireRole(access, staff, { modules: [...shop.modules] })?.code).toBe('module_off')
    expect(requireRole(access, staff, { modules: ['handbook'] })?.code).toBe('forbidden')
    expect(requireRole(access, { ...staff, role: 'manager' }, { modules: ['handbook'] })).toBeNull()
    expect(requireRole(access, { ...staff, role: 'owner' }, { modules: ['handbook'] })).toBeNull()
  })

  it('lets a before-setup route through with no business', () => {
    expect(requireRole({ role: 'owner', beforeSetup: true }, { ...staff, role: 'owner' }, null)).toBeNull()
    expect(requireRole({ role: 'owner', beforeSetup: true }, staff, null)?.code).toBe('forbidden')
  })
})
