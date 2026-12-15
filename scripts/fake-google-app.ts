/**
 * The fake Google itself, written against the web's Request and Response so it
 * runs both behind the node server in `fake-google.ts` and inside a Worker
 * test, where `fetch` is replaced by `fakeGoogle().fetch`.
 *
 * How it is laid out:
 *   - `State` is everything the fake remembers. Tests read it at GET /_state
 *     and clear it with POST /_reset.
 *   - `routes` is the list of endpoints. A feature that needs another Google
 *     endpoint adds its state to `State` and one entry to `routes`.
 *   - Every request to a Google-shaped endpoint is recorded in
 *     `state.requests`, so a test can assert on what the app sent.
 *   - Paths starting with an underscore are controls for tests: `/_fail`
 *     makes matching requests fail, `/_revoke` withdraws every grant as the
 *     account holder would, `/_expire` ends every access token, and
 *     `/_delete-calendar` removes a calendar as its owner would.
 *
 * Sign-in: the authorize page lists the people of the demo fixture and takes
 * any other email, so a test or a developer picks who signs in. No password
 * exists. The token endpoint checks the client, the redirect address and the
 * PKCE verifier the way Google does, then answers with an ID token for the
 * chosen email.
 *
 * Calendar: an authorization that asks for `access_type=offline` gets a
 * refresh token the first time an account consents to a client, and again
 * only with `prompt=consent`, as at Google. Calendars, their sharing rules
 * and their events live in `state.calendars`. Event ids follow Google's rule,
 * an inserted id that exists (even deleted) answers 409, and deleting a
 * deleted event answers 410.
 */
import { demo } from './fixtures/demo.ts'

/** An account that exists at Google and was never invited to the business. */
export const STRANGER_EMAIL = 'stranger@example.com'

const APP_CREATED = 'https://www.googleapis.com/auth/calendar.app.created'
const ACLS = 'https://www.googleapis.com/auth/calendar.acls'
export const CALENDAR_SCOPES = [APP_CREATED, ACLS]

export interface RecordedRequest {
  method: string
  path: string
  at: string
}

/** A sign-in that has reached the authorize page or been approved there. */
interface Authorization {
  clientId: string
  redirectUri: string
  state: string
  nonce: string
  codeChallenge: string
  scopes: string[]
  offline: boolean
  forceConsent: boolean
  /** Set once an account is chosen. */
  email?: string
}

export interface Grant {
  email: string
  clientId: string
  scopes: string[]
  revoked: boolean
}

export interface AccessToken {
  /** The refresh token it came from, or null for a sign-in. */
  grant: string | null
  email: string
  scopes: string[]
  expiresAt: number
  revoked?: boolean
}

export interface FakeEvent {
  id: string
  status: 'confirmed' | 'cancelled'
  summary?: string
  location?: string
  description?: string
  start?: { dateTime: string; timeZone?: string }
  end?: { dateTime: string; timeZone?: string }
}

export interface FakeCalendar {
  id: string
  owner: string
  summary: string
  description?: string
  timeZone?: string
  acl: Record<string, { role: string; scope: { type: string; value: string } }>
  events: Record<string, FakeEvent>
}

/** A failure a test asked for. It answers matching requests until `times` runs out or `until` passes. */
export interface Failure {
  status: number
  method?: string
  /** A substring of the path. */
  path?: string
  /** A substring of the request body, to fail a request about one person only. */
  body?: string
  times?: number
  until?: number
  reason?: string
  retryAfter?: number
}

export interface State {
  requests: RecordedRequest[]
  /** The emails offered on the authorize page. */
  accounts: string[]
  /** Keyed by the request id while the page is open, then by the code handed to the app. */
  authorizations: Record<string, Authorization>
  /** Every email that completed a sign-in, in order. */
  signIns: string[]
  /** Keyed by refresh token. */
  grants: Record<string, Grant>
  accessTokens: Record<string, AccessToken>
  /** `client email` pairs that have already consented to offline access. */
  consents: string[]
  calendars: Record<string, FakeCalendar>
  failures: Failure[]
  /** Scopes the account holder unticks on the consent screen. */
  declinedScopes: string[]
  /** Addresses Google will not share a calendar with. */
  refusedAddresses: string[]
  /** Leaves the refresh token out of the next code exchanges, as Google does for a consent it already holds. */
  withholdRefreshToken: boolean
  serial: number
}

function emptyState(): State {
  return {
    requests: [],
    accounts: [...demo.people.map((person) => person.email), STRANGER_EMAIL],
    authorizations: {},
    signIns: [],
    grants: {},
    accessTokens: {},
    consents: [],
    calendars: {},
    failures: [],
    declinedScopes: [],
    refusedAddresses: [],
    withholdRefreshToken: false,
    serial: 0,
  }
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function base64Url(value: string | Uint8Array): string {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

async function sha256Url(value: string): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
}

function authorizePage(requestId: string, accounts: string[], scopes: string[]): string {
  const choose = (email: string) => `
      <form method="get" action="/_approve">
        <input type="hidden" name="request" value="${escapeHtml(requestId)}">
        <button name="email" value="${escapeHtml(email)}">${escapeHtml(email)}</button>
      </form>`
  const calendar = scopes.some((scope) => CALENDAR_SCOPES.includes(scope))
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Fake Google sign-in</title>
    <style>
      body { font: 16px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color-scheme: light dark; }
      h1 { font-size: 1.25rem; }
      form { margin: 0 0 0.5rem; display: flex; gap: 0.5rem; }
      button, input { font: inherit; padding: 0.6rem 0.8rem; border-radius: 8px; border: 1px solid #8888; }
      button { cursor: pointer; flex: 1; text-align: start; }
      input[type=email] { flex: 1; min-width: 0; }
      .other button { flex: 0 0 auto; }
      p { color: #777; }
    </style>
  </head>
  <body>
    <h1>Fake Google sign-in</h1>
    <p>This stands in for Google on this computer. Choose who signs in.</p>
    ${calendar ? '<p>The app asks to make calendars and share them.</p>' : ''}
    ${accounts.map(choose).join('')}
    <form class="other" method="get" action="/_approve">
      <input type="hidden" name="request" value="${escapeHtml(requestId)}">
      <input type="email" name="email" aria-label="Another email" placeholder="another@example.com" required>
      <button>Use this email</button>
    </form>
    <form method="get" action="/_approve">
      <input type="hidden" name="request" value="${escapeHtml(requestId)}">
      <button name="cancel" value="1">Cancel</button>
    </form>
  </body>
</html>`
}

interface Reply {
  status?: number
  headers?: Record<string, string>
  json?: unknown
  body?: string
}

function redirect(location: string): Reply {
  return { status: 302, headers: { location }, body: '' }
}

function oauthError(error: string, description: string): Reply {
  return { status: 400, json: { error, error_description: description } }
}

function apiError(status: number, reason: string, message: string): Reply {
  return { status, json: { error: { code: status, message, errors: [{ domain: 'global', reason, message }] } } }
}

const notFound = () => apiError(404, 'notFound', 'Not Found')

interface Context {
  state: State
  url: URL
  request: Request
  body: string
}

interface Route {
  method: string
  path: string | RegExp
  /** Control endpoints start with an underscore and are left out of `state.requests`. */
  handle(context: Context, match: RegExpMatchArray | null): Reply | Promise<Reply>
}

const ACCESS_SECONDS = 3600

function issueAccessToken(state: State, grant: string | null, email: string, scopes: string[]): string {
  const token = `fake-access-${crypto.randomUUID()}`
  state.accessTokens[token] = { grant, email, scopes, expiresAt: Date.now() + ACCESS_SECONDS * 1000 }
  return token
}

/** The account behind a Calendar request, or the reply that refuses it. */
function caller(context: Context, scope: string): { email: string } | Reply {
  const header = context.request.headers.get('authorization') ?? ''
  const token = context.state.accessTokens[header.replace(/^Bearer /, '')]
  const grant = token?.grant ? context.state.grants[token.grant] : undefined
  if (!token || token.revoked || token.expiresAt < Date.now() || !grant || grant.revoked) {
    return apiError(401, 'authError', 'Invalid Credentials')
  }
  if (!token.scopes.includes(scope)) return apiError(403, 'insufficientPermissions', 'Insufficient Permission')
  return { email: token.email }
}

function json(body: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(body)
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** The calendar a request names, when the caller owns it. */
function ownedCalendar(context: Context, encodedId: string, scope = APP_CREATED): { calendar: FakeCalendar } | Reply {
  const who = caller(context, scope)
  if (!('email' in who)) return who
  const calendar = context.state.calendars[decodeURIComponent(encodedId)]
  if (!calendar || calendar.owner !== who.email) return notFound()
  return { calendar }
}

const EVENT_ID = /^[a-v0-9]{5,1024}$/
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

function eventFrom(id: string, body: Record<string, unknown>): FakeEvent {
  return { ...(body as Partial<FakeEvent>), id, status: body.status === 'cancelled' ? 'cancelled' : 'confirmed' }
}

export function createFakeGoogleApp() {
  let state = emptyState()

  const routes: Route[] = [
    { method: 'GET', path: '/_state', handle: () => ({ json: state }) },
    {
      method: 'POST',
      path: '/_reset',
      handle: () => {
        state = emptyState()
        return { json: { ok: true } }
      },
    },
    {
      method: 'POST',
      path: '/_fail',
      handle: ({ body }) => {
        const failure = json(body) as unknown as Failure & { forMs?: number }
        const { forMs, ...rest } = failure
        state.failures.push({ ...rest, ...(forMs ? { until: Date.now() + forMs } : {}) })
        return { json: { ok: true } }
      },
    },
    {
      method: 'POST',
      path: '/_recover',
      handle: () => {
        state.failures = []
        return { json: { ok: true } }
      },
    },
    {
      method: 'POST',
      path: '/_configure',
      handle: ({ body }) => {
        const options = json(body)
        if (Array.isArray(options.declinedScopes)) state.declinedScopes = options.declinedScopes.map(String)
        if (Array.isArray(options.refusedAddresses)) state.refusedAddresses = options.refusedAddresses.map(String)
        if (typeof options.withholdRefreshToken === 'boolean') state.withholdRefreshToken = options.withholdRefreshToken
        return { json: { ok: true } }
      },
    },
    {
      method: 'POST',
      path: '/_revoke',
      handle: () => {
        for (const grant of Object.values(state.grants)) grant.revoked = true
        return { json: { ok: true } }
      },
    },
    {
      method: 'POST',
      path: '/_expire',
      handle: () => {
        for (const token of Object.values(state.accessTokens)) token.expiresAt = 0
        return { json: { ok: true } }
      },
    },
    {
      method: 'POST',
      path: '/_delete-calendar',
      handle: ({ body }) => {
        delete state.calendars[String(json(body).id)]
        return { json: { ok: true } }
      },
    },
    {
      method: 'GET',
      path: '/o/oauth2/v2/auth',
      handle: ({ url }) => {
        const param = (name: string) => url.searchParams.get(name) ?? ''
        const missing = ['client_id', 'redirect_uri', 'state', 'nonce', 'code_challenge'].filter((name) => !param(name))
        if (missing.length > 0 || param('response_type') !== 'code' || param('code_challenge_method') !== 'S256') {
          return { status: 400, body: `The sign-in request is missing or has a wrong ${missing.join(', ') || 'response_type or code_challenge_method'}.` }
        }
        const scopes = param('scope').split(' ').filter(Boolean)
        if (!scopes.includes('openid') || !scopes.includes('email')) {
          return { status: 400, body: 'The sign-in request must ask for the openid and email scopes.' }
        }
        const requestId = crypto.randomUUID()
        state.authorizations[requestId] = {
          clientId: param('client_id'),
          redirectUri: param('redirect_uri'),
          state: param('state'),
          nonce: param('nonce'),
          codeChallenge: param('code_challenge'),
          scopes,
          offline: param('access_type') === 'offline',
          forceConsent: param('prompt').split(' ').includes('consent'),
        }
        return { body: authorizePage(requestId, state.accounts, scopes) }
      },
    },
    {
      method: 'GET',
      path: '/_approve',
      handle: ({ url }) => {
        const requestId = url.searchParams.get('request') ?? ''
        const authorization = state.authorizations[requestId]
        if (!authorization) return { status: 400, body: 'This sign-in page has expired. Start again from the app.' }
        delete state.authorizations[requestId]
        const back = new URL(authorization.redirectUri)
        back.searchParams.set('state', authorization.state)
        const email = url.searchParams.get('email')
        if (url.searchParams.has('cancel') || !email) {
          back.searchParams.set('error', 'access_denied')
          return redirect(back.toString())
        }
        const code = crypto.randomUUID()
        state.authorizations[code] = { ...authorization, email: email.trim().toLowerCase() }
        back.searchParams.set('code', code)
        return redirect(back.toString())
      },
    },
    {
      method: 'POST',
      path: '/token',
      handle: async ({ body }) => {
        const form = new URLSearchParams(body)
        if (form.get('grant_type') === 'refresh_token') {
          const refreshToken = form.get('refresh_token') ?? ''
          const grant = state.grants[refreshToken]
          if (!grant || grant.revoked) return oauthError('invalid_grant', 'Token has been expired or revoked.')
          if (form.get('client_id') !== grant.clientId || !form.get('client_secret')) {
            return oauthError('invalid_client', 'The client id or secret is wrong.')
          }
          return {
            json: {
              access_token: issueAccessToken(state, refreshToken, grant.email, grant.scopes),
              expires_in: ACCESS_SECONDS,
              scope: grant.scopes.join(' '),
              token_type: 'Bearer',
            },
          }
        }

        const code = form.get('code') ?? ''
        const authorization = state.authorizations[code]
        // A code works once, as at Google.
        delete state.authorizations[code]
        if (form.get('grant_type') !== 'authorization_code') return oauthError('unsupported_grant_type', 'Only authorization_code is supported.')
        if (!authorization?.email) return oauthError('invalid_grant', 'The code is unknown or was already used.')
        if (form.get('client_id') !== authorization.clientId || !form.get('client_secret')) {
          return oauthError('invalid_client', 'The client id or secret is wrong.')
        }
        if (form.get('redirect_uri') !== authorization.redirectUri) {
          return oauthError('invalid_grant', 'The redirect address does not match the one the sign-in started with.')
        }
        if ((await sha256Url(form.get('code_verifier') ?? '')) !== authorization.codeChallenge) {
          return oauthError('invalid_grant', 'The PKCE verifier does not match.')
        }

        const now = Math.floor(Date.now() / 1000)
        const email = authorization.email
        const claims = {
          iss: 'https://accounts.google.com',
          aud: authorization.clientId,
          sub: (await sha256Url(email)).slice(0, 21),
          email,
          email_verified: true,
          nonce: authorization.nonce,
          iat: now,
          exp: now + 3600,
        }
        state.signIns.push(email)
        const granted = authorization.scopes.filter((scope) => !state.declinedScopes.includes(scope))
        const consent = `${authorization.clientId} ${email}`
        let refreshToken: string | undefined
        // Google hands out a refresh token on the first consent, and later only when the app asks for consent again.
        if (authorization.offline && !state.withholdRefreshToken && (authorization.forceConsent || !state.consents.includes(consent))) {
          refreshToken = `fake-refresh-${crypto.randomUUID()}`
          state.grants[refreshToken] = { email, clientId: authorization.clientId, scopes: granted, revoked: false }
          if (!state.consents.includes(consent)) state.consents.push(consent)
        }
        return {
          json: {
            access_token: issueAccessToken(state, refreshToken ?? null, email, granted),
            expires_in: ACCESS_SECONDS,
            scope: granted.join(' '),
            token_type: 'Bearer',
            ...(refreshToken ? { refresh_token: refreshToken } : {}),
            id_token: [base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })), base64Url(JSON.stringify(claims)), base64Url('fake-signature')].join('.'),
          },
        }
      },
    },
    {
      method: 'POST',
      path: '/revoke',
      handle: ({ body, url }) => {
        const token = new URLSearchParams(body).get('token') ?? url.searchParams.get('token') ?? ''
        const access = state.accessTokens[token]
        const grant = state.grants[token] ?? state.grants[access?.grant ?? '']
        const email = grant?.email ?? access?.email
        if (!email || grant?.revoked || access?.revoked) return oauthError('invalid_token', 'Token expired or revoked')
        // As at Google, revoking any one token withdraws the app's whole access to that account.
        for (const each of Object.values(state.grants)) if (each.email === email && (!grant || each.clientId === grant.clientId)) each.revoked = true
        for (const each of Object.values(state.accessTokens)) if (each.email === email) each.revoked = true
        return { json: {} }
      },
    },
    {
      method: 'POST',
      path: '/calendar/v3/calendars',
      handle: (context) => {
        const who = caller(context, APP_CREATED)
        if (!('email' in who)) return who
        const body = json(context.body)
        state.serial += 1
        const id = `c${state.serial}-${crypto.randomUUID().slice(0, 8)}@group.calendar.google.com`
        const calendar: FakeCalendar = {
          id,
          owner: who.email,
          summary: String(body.summary ?? ''),
          ...(typeof body.description === 'string' ? { description: body.description } : {}),
          ...(typeof body.timeZone === 'string' ? { timeZone: body.timeZone } : {}),
          acl: {},
          events: {},
        }
        state.calendars[id] = calendar
        return { json: { kind: 'calendar#calendar', id, summary: calendar.summary, timeZone: calendar.timeZone } }
      },
    },
    {
      method: 'PATCH',
      path: /^\/calendar\/v3\/calendars\/([^/]+)$/,
      handle: (context, match) => {
        const found = ownedCalendar(context, match?.[1] ?? '')
        if (!('calendar' in found)) return found
        const body = json(context.body)
        if (typeof body.summary === 'string') found.calendar.summary = body.summary
        return { json: { id: found.calendar.id, summary: found.calendar.summary } }
      },
    },
    {
      method: 'DELETE',
      path: /^\/calendar\/v3\/calendars\/([^/]+)$/,
      handle: (context, match) => {
        const found = ownedCalendar(context, match?.[1] ?? '')
        if (!('calendar' in found)) return found
        delete state.calendars[found.calendar.id]
        return { status: 204, body: '' }
      },
    },
    {
      method: 'POST',
      path: /^\/calendar\/v3\/calendars\/([^/]+)\/acl$/,
      handle: (context, match) => {
        const found = ownedCalendar(context, match?.[1] ?? '', ACLS)
        if (!('calendar' in found)) return found
        const body = json(context.body)
        const scope = (body.scope ?? {}) as { type?: string; value?: string }
        const value = String(scope.value ?? '').toLowerCase()
        if (scope.type !== 'user' || !EMAIL.test(value) || state.refusedAddresses.includes(value)) {
          return apiError(400, 'invalid', 'Invalid scope value.')
        }
        const id = `user:${value}`
        found.calendar.acl[id] = { role: String(body.role), scope: { type: 'user', value } }
        return { json: { kind: 'calendar#aclRule', id, ...found.calendar.acl[id] } }
      },
    },
    {
      method: 'DELETE',
      path: /^\/calendar\/v3\/calendars\/([^/]+)\/acl\/([^/]+)$/,
      handle: (context, match) => {
        const found = ownedCalendar(context, match?.[1] ?? '', ACLS)
        if (!('calendar' in found)) return found
        const rule = decodeURIComponent(match?.[2] ?? '')
        if (!found.calendar.acl[rule]) return notFound()
        delete found.calendar.acl[rule]
        return { status: 204, body: '' }
      },
    },
    {
      method: 'POST',
      path: /^\/calendar\/v3\/calendars\/([^/]+)\/events$/,
      handle: (context, match) => {
        const found = ownedCalendar(context, match?.[1] ?? '')
        if (!('calendar' in found)) return found
        const body = json(context.body)
        const id = String(body.id ?? '')
        if (!EVENT_ID.test(id)) return apiError(400, 'invalid', 'Invalid resource id value.')
        if (found.calendar.events[id]) return apiError(409, 'duplicate', 'The requested identifier already exists.')
        found.calendar.events[id] = eventFrom(id, body)
        return { json: found.calendar.events[id] }
      },
    },
    {
      method: 'PUT',
      path: /^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)$/,
      handle: (context, match) => {
        const found = ownedCalendar(context, match?.[1] ?? '')
        if (!('calendar' in found)) return found
        const id = decodeURIComponent(match?.[2] ?? '')
        if (!found.calendar.events[id]) return notFound()
        found.calendar.events[id] = eventFrom(id, json(context.body))
        return { json: found.calendar.events[id] }
      },
    },
    {
      method: 'DELETE',
      path: /^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)$/,
      handle: (context, match) => {
        const found = ownedCalendar(context, match?.[1] ?? '')
        if (!('calendar' in found)) return found
        const event = found.calendar.events[decodeURIComponent(match?.[2] ?? '')]
        if (!event) return notFound()
        if (event.status === 'cancelled') return apiError(410, 'deleted', 'Resource has been deleted')
        event.status = 'cancelled'
        return { status: 204, body: '' }
      },
    },
  ]

  /** The failure a test asked for that matches this request, counted down as it is used. */
  function injected(method: string, path: string, body: string): Reply | null {
    const now = Date.now()
    state.failures = state.failures.filter((failure) => (failure.times === undefined || failure.times > 0) && (failure.until === undefined || failure.until > now))
    const failure = state.failures.find(
      (candidate) =>
        (!candidate.method || candidate.method === method) && (!candidate.path || path.includes(candidate.path)) && (!candidate.body || body.includes(candidate.body)),
    )
    if (!failure) return null
    if (failure.times !== undefined) failure.times -= 1
    const reply = apiError(failure.status, failure.reason ?? (failure.status >= 500 ? 'backendError' : 'failed'), 'Injected by the fake')
    return failure.retryAfter ? { ...reply, headers: { 'retry-after': String(failure.retryAfter) } } : reply
  }

  async function fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const method = request.method
    const path = url.pathname

    let match: RegExpMatchArray | null = null
    const route = routes.find((candidate) => {
      if (candidate.method !== method) return false
      if (typeof candidate.path === 'string') return candidate.path === path
      match = path.match(candidate.path)
      return match !== null
    })

    const control = path.startsWith('/_')
    if (!control) state.requests.push({ method, path: path + url.search, at: new Date().toISOString() })

    let reply: Reply
    const body = method === 'GET' ? '' : await request.text()
    const failure = control ? null : injected(method, path, body)
    if (failure) {
      reply = failure
    } else if (!route) {
      reply = { status: 404, json: { error: { code: 404, message: `The fake has no ${method} ${path}` } } }
    } else {
      reply = await route.handle({ state, url, request, body }, match)
    }

    const payload = reply.json === undefined ? (reply.body ?? '') : JSON.stringify(reply.json)
    return new Response(reply.status === 204 ? null : payload, {
      status: reply.status ?? 200,
      headers: {
        'content-type': reply.json === undefined ? 'text/html; charset=utf-8' : 'application/json',
        'cache-control': 'no-store',
        ...reply.headers,
      },
    })
  }

  return {
    fetch,
    get state() {
      return state
    },
  }
}
