import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { expect, vi } from 'vitest'
import type { Role } from '../../src/shared/domain.ts'
import { MODULES, type ModuleId } from '../../src/shared/modules.ts'

export const ORIGIN = 'https://backroom.test'
export const SESSION_COOKIE = '__Host-backroom_session'

type WorkerFetch = (request: Request) => Promise<Response>

/** Sends a request to the Worker under test. A test app with its own routes can stand in for it. */
let target: WorkerFetch = (request) => exports.default.fetch(request)

export function useApp(app: { fetch: (request: Request, env: Env) => Response | Promise<Response> } | null) {
  target = app ? async (request) => app.fetch(request, env) : (request) => exports.default.fetch(request)
}

export interface CallOptions {
  method?: string
  body?: unknown
  cookie?: string
  /** Set to null to send the request the way another site's page would, with no Origin. */
  origin?: string | null
  headers?: Record<string, string>
  /** Another address the app is served at, such as a custom domain over plain http. Origin follows it. */
  base?: string
}

export function call(path: string, options: CallOptions = {}): Promise<Response> {
  const { method = 'GET', body, cookie, base = ORIGIN, origin = base } = options
  const headers = new Headers(options.headers)
  if (cookie) headers.set('cookie', cookie)
  if (origin) headers.set('origin', origin)
  if (body !== undefined) headers.set('content-type', 'application/json')
  return target(
    new Request(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    }),
  )
}

export function migrate() {
  return applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
}

export async function seedBusiness(modules: readonly ModuleId[] = MODULES) {
  await env.DB.prepare(
    `INSERT INTO business (id, name, time_zone, week_start, pay_period, pay_period_anchor, modules)
     VALUES (1, 'Test Shop', 'America/Chicago', 1, 'biweekly', '2026-01-05', ?)
     ON CONFLICT (id) DO UPDATE SET modules = excluded.modules`,
  )
    .bind(JSON.stringify(modules))
    .run()
}

export async function addPerson(email: string, role: Role, state: 'invited' | 'active' | 'removed' = 'active') {
  const id = `per-${email}`
  await env.DB.prepare(
    `INSERT INTO person (id, email, display_name, role, state) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET role = excluded.role, state = excluded.state`,
  )
    .bind(id, email, email.split('@')[0], role, state)
    .run()
  return id
}

function cookieFrom(response: Response, name: string): string | null {
  for (const header of response.headers.getSetCookie()) {
    const [pair = ''] = header.split(';')
    if (pair.startsWith(`${name}=`) && pair.length > name.length + 1) return pair
  }
  return null
}

export interface IdTokenOverrides {
  aud?: string
  nonce?: string
  exp?: number
  iss?: string
  email_verified?: boolean
  /** The Google account's own id. Each email gets one of its own unless a test says otherwise. */
  sub?: string
}

export interface SignInAttempt {
  /** The callback's answer: a redirect into the app or back to the sign-in page. */
  response: Response
  /** `name=value` of the session cookie, or null when none was set. */
  cookie: string | null
  /** Where the Worker sent the code to be exchanged. */
  tokenUrl: string | null
}

/**
 * Walks the real sign-in routes. Google's token endpoint is the one piece
 * replaced, with an answer for `email`.
 */
export async function signIn(
  email: string,
  options: {
    claims?: IdTokenOverrides
    tamperState?: boolean
    returnTo?: string
    query?: string
    /** Rewrites the return path inside the pending cookie, as a tampered or older cookie would carry it. */
    pendingReturnTo?: string
    /** Cookies the browser already holds, as `name=value`, sent with the callback. */
    callbackCookie?: string
    /** Sends the pending sign-in back under this cookie name, as a cookie planted by another subdomain would arrive. */
    pendingName?: string
    /** Signs in at another address the app is served at. See `CallOptions.base`. */
    base?: string
  } = {},
): Promise<SignInAttempt> {
  const query = options.query ?? (options.returnTo ? `?return=${encodeURIComponent(options.returnTo)}` : '')
  const start = await call(`/api/auth/google/start${query}`, { base: options.base })
  const authorize = new URL(start.headers.get('location') ?? '')
  const encode = (value: unknown) => btoa(JSON.stringify(value)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
  let pending = cookieFrom(start, '__Host-backroom_signin') ?? cookieFrom(start, 'backroom_signin')
  if (pending && options.pendingReturnTo !== undefined) {
    const [name, value = ''] = pending.split('=')
    const decoded = JSON.parse(atob(value.replaceAll('-', '+').replaceAll('_', '/')))
    pending = `${name}=${encode({ ...decoded, returnTo: options.pendingReturnTo })}`
  }
  if (pending && options.pendingName) pending = `${options.pendingName}=${pending.split('=')[1]}`

  let tokenUrl: string | null = null
  const claims = {
    iss: 'https://accounts.google.com',
    aud: authorize.searchParams.get('client_id'),
    sub: `google-${email.toLowerCase()}`,
    email,
    email_verified: true,
    nonce: authorize.searchParams.get('nonce'),
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...options.claims,
  }
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    tokenUrl = String(input instanceof Request ? input.url : input)
    return Response.json({ id_token: `${encode({ alg: 'RS256' })}.${encode(claims)}.c2ln` })
  })
  try {
    const state = options.tamperState ? 'not-the-state' : authorize.searchParams.get('state')
    const cookie = [pending, options.callbackCookie].filter(Boolean).join('; ') || undefined
    const response = await call(`/api/auth/google/callback?code=test-code&state=${state}`, { cookie, base: options.base })
    return { response, cookie: cookieFrom(response, SESSION_COOKIE) ?? cookieFrom(response, 'backroom_session'), tokenUrl }
  } finally {
    vi.unstubAllGlobals()
  }
}

export type Actor = Role | 'signed_out'

/** One signed-in person per role, each created on first use. */
export async function cookieFor(actor: Actor): Promise<string | undefined> {
  if (actor === 'signed_out') return undefined
  const email = `${actor}@example.com`
  await addPerson(email, actor)
  const { cookie } = await signIn(email)
  if (!cookie) throw new Error(`Could not sign in as ${email}`)
  return cookie
}

/**
 * The refusal code in any answer, for a check that covers every route. Every
 * refusal is JSON. A body that is not JSON, such as a CSV file, must be a
 * success, so a text or HTML error page fails here instead of passing as a file.
 */
export async function codeOf(response: Response): Promise<string | undefined> {
  if (response.headers.get('content-type')?.includes('application/json')) return errorCode(response)
  expect(response.status, `a body that is not JSON came with status ${response.status}`).toBeLessThan(300)
  return undefined
}

export async function errorCode(response: Response): Promise<string | undefined> {
  const body: { error?: { code?: string } } = await response.clone().json()
  return body.error?.code
}

export async function auditActions(): Promise<string[]> {
  const { results } = await env.DB.prepare('SELECT action FROM audit_event ORDER BY id').all<{ action: string }>()
  return results.map((row) => row.action)
}
