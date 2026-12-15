import { z } from 'zod'
import { fakeGoogleBase } from '../auth/google.ts'

/**
 * The narrowest scopes that do the job: make calendars and manage only those
 * the app made, and share them. `openid email` names the connected account on
 * the settings page. Full calendar access is never asked for.
 */
export const CALENDAR_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/calendar.app.created',
  'https://www.googleapis.com/auth/calendar.acls',
] as const

export function calendarEndpoints(env: Env) {
  const fake = fakeGoogleBase(env)
  return {
    authorize: `${fake || 'https://accounts.google.com'}/o/oauth2/v2/auth`,
    token: `${fake || 'https://oauth2.googleapis.com'}/token`,
    revoke: `${fake || 'https://oauth2.googleapis.com'}/revoke`,
    api: `${fake || 'https://www.googleapis.com'}/calendar/v3`,
  }
}

const tokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
  id_token: z.string().optional(),
})
export type TokenAnswer = z.infer<typeof tokenSchema>

const oauthErrorSchema = z.object({ error: z.string() })
const apiErrorSchema = z.object({
  error: z.object({ errors: z.array(z.object({ reason: z.string() })).optional() }),
})

function form(values: Record<string, string>) {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(values),
  }
}

export async function exchangeCode(
  env: Env,
  input: { code: string; redirectUri: string; verifier: string },
): Promise<{ ok: true; tokens: TokenAnswer } | { ok: false; reason: string }> {
  const response = await fetch(
    calendarEndpoints(env).token,
    form({
      grant_type: 'authorization_code',
      code: input.code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: input.redirectUri,
      code_verifier: input.verifier,
    }),
  )
  if (!response.ok) return { ok: false, reason: `token endpoint answered ${response.status}` }
  const tokens = tokenSchema.safeParse(await response.json().catch(() => null))
  return tokens.success ? { ok: true, tokens: tokens.data } : { ok: false, reason: 'token response had no access token' }
}

/** Withdraws the app's access at Google. Best effort: the caller forgets the token either way. */
export async function revokeToken(env: Env, token: string): Promise<boolean> {
  const response = await fetch(calendarEndpoints(env).revoke, form({ token })).catch(() => null)
  return response?.ok ?? false
}

/** Why a run stopped calling Google. The rows it holds wait for a later run. */
export class SyncStop extends Error {
  readonly kind: 'budget' | 'deadline' | 'rate_limited' | 'revoked'
  readonly retryAt: Date | null

  constructor(kind: SyncStop['kind'], retryAt: Date | null = null) {
    super(kind)
    this.kind = kind
    this.retryAt = retryAt
  }
}

/** Google did not answer usefully: a 5xx, a network error, or an answer that does not parse. The row backs off. */
export class Unavailable extends Error {
  readonly retryAfterSeconds: number | null

  constructor(retryAfterSeconds: number | null = null) {
    super('google_unavailable')
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export interface Answer {
  status: number
  body: unknown
}

const RATE_LIMIT_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'dailyLimitExceeded'])

function retryAfterOf(response: Response): number | null {
  const value = Number(response.headers.get('retry-after'))
  return Number.isFinite(value) && value > 0 ? value : null
}

export interface AccessToken {
  token: string
  expiresAt: Date
}

/**
 * Calls the Calendar API for one run. Every request to Google counts against
 * `budget`, the token refresh included, and none starts after `deadline`.
 * A 401 refreshes the token once; a refused refresh means the owner must
 * connect again. A rate limit stops the run. A 5xx throws `Unavailable`.
 * Any other answer goes back to the caller, which knows what a 404 or a 409
 * means for the thing it was doing.
 */
export class CalendarApi {
  calls = 0
  /** Set when this run got a new access token, so the caller can store it. */
  refreshed: AccessToken | null = null
  private access: AccessToken | null
  private refreshedThisRun = false
  private readonly env: Env
  private readonly refreshToken: string
  private readonly budget: number
  private readonly deadline: number

  constructor(env: Env, refreshToken: string, cached: AccessToken | null, budget: number, deadline: number) {
    this.env = env
    this.refreshToken = refreshToken
    this.access = cached
    this.budget = budget
    this.deadline = deadline
  }

  private now(): number {
    return Date.now()
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    if (this.calls >= this.budget) throw new SyncStop('budget')
    if (this.now() > this.deadline) throw new SyncStop('deadline')
    this.calls += 1
    try {
      return await fetch(url, init)
    } catch {
      throw new Unavailable()
    }
  }

  private async refresh(): Promise<string> {
    const response = await this.send(
      calendarEndpoints(this.env).token,
      form({
        grant_type: 'refresh_token',
        refresh_token: this.refreshToken,
        client_id: this.env.GOOGLE_CLIENT_ID,
        client_secret: this.env.GOOGLE_CLIENT_SECRET,
      }),
    )
    const body: unknown = await response.json().catch(() => null)
    if (response.status === 400 || response.status === 401) {
      const error = oauthErrorSchema.safeParse(body)
      if (error.success && ['invalid_grant', 'unauthorized_client', 'invalid_client'].includes(error.data.error)) {
        throw new SyncStop('revoked')
      }
    }
    const tokens = tokenSchema.safeParse(body)
    if (!response.ok || !tokens.success) throw new Unavailable(retryAfterOf(response))
    this.refreshedThisRun = true
    this.access = { token: tokens.data.access_token, expiresAt: new Date(this.now() + tokens.data.expires_in * 1000) }
    this.refreshed = this.access
    return this.access.token
  }

  private async token(): Promise<string> {
    // A minute of margin, so a token does not run out between the check and Google's.
    if (this.access && this.access.expiresAt.getTime() - 60_000 > this.now()) return this.access.token
    return this.refresh()
  }

  async call(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<Answer> {
    const url = `${calendarEndpoints(this.env).api}${path}`
    const init = (token: string): RequestInit => ({
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    let response = await this.send(url, init(await this.token()))
    if (response.status === 401) {
      if (this.refreshedThisRun) throw new SyncStop('revoked')
      response = await this.send(url, init(await this.refresh()))
      if (response.status === 401) throw new SyncStop('revoked')
    }
    const answer: unknown = response.status === 204 ? null : await response.json().catch(() => null)
    const reasons = apiErrorSchema.safeParse(answer).data?.error.errors?.map((error) => error.reason) ?? []
    if (response.status === 429 || (response.status === 403 && reasons.some((reason) => RATE_LIMIT_REASONS.has(reason)))) {
      throw new SyncStop('rate_limited', new Date(this.now() + (retryAfterOf(response) ?? 60) * 1000))
    }
    if (response.status >= 500) throw new Unavailable(retryAfterOf(response))
    return { status: response.status, body: answer }
  }
}

/** The path of a calendar, or of something inside it. */
export function calendarPath(calendarId: string, ...rest: string[]): string {
  return ['/calendars', encodeURIComponent(calendarId), ...rest.map(encodeURIComponent)].join('/')
}

export const createdCalendarSchema = z.object({ id: z.string().min(1) })
