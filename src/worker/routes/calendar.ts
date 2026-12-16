import { asc, eq, ne, sql, type SQL } from 'drizzle-orm'
import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import type { CalendarConnectResult, CalendarConnectStart, CalendarPersonStatus, CalendarProblem, CalendarStatusResponse } from '../../shared/api.ts'
import { calendarCallbackSchema } from '../../shared/schemas.ts'
import { refuse, router } from '../app.ts'
import { audit } from '../audit.ts'
import { appCookie } from '../auth/cookies.ts'
import { base64Url, fromBase64Url, randomToken, sha256 } from '../auth/encoding.ts'
import { emailFromIdToken } from '../auth/google.ts'
import { allow } from '../auth/guard.ts'
import { CALENDAR_SCOPES, calendarEndpoints, exchangeCode, revokeToken } from '../calendar/client.ts'
import { seal, unseal } from '../calendar/crypto.ts'
import { historyStart, queueEverything } from '../calendar/outbox.ts'
import { database } from '../db/client.ts'
import { calendarAccount, calendarLink, person, syncOutbox } from '../db/schema.ts'
import { query } from '../validate.ts'

/** Only an owner connects the business's Google account, and only while the module is on. Reading the status and disconnecting work with it off. */
const owner = allow({ role: 'owner', module: 'calendar_sync' })

const PENDING_COOKIE = 'backroom_calendar'
const PENDING_SECONDS = 600

const pendingSchema = z.object({ state: z.string(), verifier: z.string(), nonce: z.string(), personId: z.string() })

function callbackUrl(c: Context): string {
  return `${new URL(c.req.url).origin}/api/calendar/callback`
}

function pendingCookie(c: Context) {
  // Lax, because the browser arrives at the callback from Google's site.
  return appCookie(c, PENDING_COOKIE, 'Lax')
}

const backToSettings = (c: Context, result: CalendarConnectResult) => c.redirect(`/settings?calendar=${result}#calendar`, 302)

const KNOWN_ERRORS = new Set<string>(['google_unavailable', 'google_forbidden', 'event_conflict', 'calendar_missing'])
const problemOf = (lastError: string): CalendarProblem => (KNOWN_ERRORS.has(lastError) ? (lastError as CalendarProblem) : 'google_rejected')

/** A row that stopped, or an address Google refuses, needs the owner; anything else only waits while the app retries. */
function personState(row: {
  email: string
  calendarId: string | null
  accountEmail: string | null
  sharedWith: string | null
  problem: 'address_refused' | null
  pending: number
  lastError: string | null
  stoppedError: string | null
}, account: string | null): Pick<CalendarPersonStatus, 'state' | 'problem'> {
  if (row.problem) return { state: 'failed', problem: row.problem }
  if (row.stoppedError) return { state: 'failed', problem: problemOf(row.stoppedError) }
  const problem = row.lastError ? problemOf(row.lastError) : null
  const shared = row.email.toLowerCase() === account || row.sharedWith === row.email.toLowerCase()
  const linked = row.calendarId !== null && row.accountEmail === account && shared && row.pending === 0
  return { state: linked ? 'linked' : 'waiting', problem }
}

/** The outbox rows about one person: their own row and their shifts'. */
const rowsOf = (personId: SQL) => sql`((kind = 'person' AND subject_id = ${personId})
  OR (kind = 'shift' AND subject_id IN (SELECT id FROM shift WHERE person_id = ${personId})))`

export const calendar = router()
  // With no module, so Settings can offer to disconnect an account still connected after sync was switched off.
  .get('/', allow({ role: 'owner' }), async (c) => {
    const db = database(c.env)
    const [accounts, people, pending] = await db.batch([
      db
        .select({ email: calendarAccount.email, state: calendarAccount.state, connectedAt: calendarAccount.connectedAt, leftBehind: calendarAccount.leftBehind })
        .from(calendarAccount),
      db
        .select({
          id: person.id,
          displayName: person.displayName,
          email: person.email,
          calendarId: calendarLink.calendarId,
          accountEmail: calendarLink.accountEmail,
          sharedWith: calendarLink.sharedWith,
          problem: calendarLink.problem,
          pending: sql<number>`(SELECT count(*) FROM sync_outbox WHERE failed_at IS NULL AND ${rowsOf(sql`${person.id}`)})`,
          lastError: sql<string | null>`(SELECT max(last_error) FROM sync_outbox WHERE failed_at IS NULL AND ${rowsOf(sql`${person.id}`)})`,
          // The person's own row first: when it stopped, its reason is the one the owner can act on.
          stoppedError: sql<string | null>`(SELECT last_error FROM sync_outbox WHERE failed_at IS NOT NULL AND ${rowsOf(sql`${person.id}`)}
            ORDER BY kind LIMIT 1)`,
        })
        .from(person)
        .leftJoin(calendarLink, eq(calendarLink.personId, person.id))
        .where(ne(person.state, 'removed'))
        .orderBy(asc(person.displayName)),
      db
        .select({ pending: sql<number>`count(*) FILTER (WHERE failed_at IS NULL)`, failed: sql<number>`count(*) FILTER (WHERE failed_at IS NOT NULL)` })
        .from(syncOutbox),
    ])
    const connection = accounts[0] ?? null
    const account = connection?.email.toLowerCase() ?? null
    const body: CalendarStatusResponse = {
      connection,
      pending: connection ? (pending[0]?.pending ?? 0) : 0,
      failed: connection ? (pending[0]?.failed ?? 0) : 0,
      people: people.map((row) => ({
        id: row.id,
        displayName: row.displayName,
        email: row.email,
        ...(connection ? personState(row, account) : { state: 'waiting' as const, problem: null }),
      })),
    }
    return c.json(body)
  })

  .post('/connect', owner, async (c) => {
    const pending = { state: randomToken(), verifier: randomToken(), nonce: randomToken(), personId: c.var.viewer.personId }
    const url = new URL(calendarEndpoints(c.env).authorize)
    url.search = new URLSearchParams({
      client_id: c.env.GOOGLE_CLIENT_ID,
      redirect_uri: callbackUrl(c),
      response_type: 'code',
      scope: CALENDAR_SCOPES.join(' '),
      state: pending.state,
      nonce: pending.nonce,
      code_challenge: await sha256(pending.verifier),
      code_challenge_method: 'S256',
      // Offline for a refresh token. Consent every time, because Google sends that token only on a consent.
      access_type: 'offline',
      prompt: 'consent select_account',
    }).toString()
    const pendingAt = pendingCookie(c)
    setCookie(c, pendingAt.name, base64Url(new TextEncoder().encode(JSON.stringify(pending))), { ...pendingAt.options, maxAge: PENDING_SECONDS })
    const body: CalendarConnectStart = { url: url.toString() }
    return c.json(body)
  })

  .get('/callback', owner, query(calendarCallbackSchema), async (c) => {
    const pendingAt = pendingCookie(c)
    const cookie = getCookie(c, pendingAt.name)
    deleteCookie(c, pendingAt.name, pendingAt.options)
    const answer = c.req.valid('query')

    let pending: z.infer<typeof pendingSchema>
    try {
      pending = pendingSchema.parse(JSON.parse(fromBase64Url(cookie ?? '')))
    } catch {
      return backToSettings(c, 'expired')
    }
    // The owner who finishes must be the one who started, in this browser.
    if (pending.personId !== c.var.viewer.personId) return backToSettings(c, 'expired')
    if (answer.error) return backToSettings(c, 'cancelled')
    if (!answer.code || answer.state !== pending.state) return backToSettings(c, 'expired')

    const exchanged = await exchangeCode(c.env, { code: answer.code, redirectUri: callbackUrl(c), verifier: pending.verifier })
    if (!exchanged.ok) {
      console.error(JSON.stringify({ message: 'calendar connection failed', reason: exchanged.reason }))
      return backToSettings(c, 'google')
    }
    const tokens = exchanged.tokens
    const who = tokens.id_token ? emailFromIdToken(c.env, tokens.id_token, pending.nonce) : null
    if (!who?.ok) {
      console.error(JSON.stringify({ message: 'calendar connection failed', reason: who?.reason ?? 'no id_token' }))
      return backToSettings(c, 'google')
    }
    const db = database(c.env)
    const previous = await db
      .select({ email: calendarAccount.email, refreshToken: calendarAccount.refreshToken, leftBehind: calendarAccount.leftBehind })
      .from(calendarAccount)
      .get()
    // Google withdraws all of the app's access to an account when any one of its tokens is revoked,
    // so a token of the connected account itself is never given back here: a failed reconnect would end a working connection.
    const sameAccount = previous?.email.toLowerCase() === who.email.toLowerCase()
    const granted = new Set((tokens.scope ?? '').split(' '))
    if (!CALENDAR_SCOPES.slice(2).every((scope) => granted.has(scope))) {
      if (!sameAccount) await revokeToken(c.env, tokens.refresh_token ?? tokens.access_token)
      return backToSettings(c, 'scopes')
    }
    if (!tokens.refresh_token) {
      if (!sameAccount) await revokeToken(c.env, tokens.access_token)
      return backToSettings(c, 'no_refresh')
    }

    const now = new Date()
    const business = c.var.business
    const values = {
      email: who.email,
      refreshToken: await seal(c.env.TOKEN_KEY, 'refresh', tokens.refresh_token),
      accessToken: await seal(c.env.TOKEN_KEY, 'access', tokens.access_token),
      accessExpiresAt: new Date(now.getTime() + tokens.expires_in * 1000).toISOString(),
      state: 'connected' as const,
      connectedBy: c.var.viewer.personId,
      connectedAt: now.toISOString(),
      pausedUntil: null,
      // The app cannot delete calendars in an account it no longer holds, so the owner is told which account keeps them.
      leftBehind:
        previous && !sameAccount ? [...new Set([...previous.leftBehind, previous.email])].filter((email) => email !== who.email) : (previous?.leftBehind ?? []),
    }
    await db.batch([
      db
        .insert(calendarAccount)
        .values({ id: 1, ...values })
        .onConflictDoUpdate({ target: calendarAccount.id, set: values }),
      ...queueEverything(db, historyStart(business.timeZone, now), false),
      audit(db, c.var.viewer, { action: 'calendar.connected', entity: 'calendar_account', entityId: '1', detail: { email: who.email } }),
    ])
    if (previous && !sameAccount) {
      const token = await unseal(c.env.TOKEN_KEY, 'refresh', previous.refreshToken)
      if (token) await revokeToken(c.env, token)
    }
    return backToSettings(c, 'connected')
  })

  .post('/resync', owner, async (c) => {
    const db = database(c.env)
    const account = await db.select({ id: calendarAccount.id }).from(calendarAccount).get()
    if (!account) return refuse(c, 409, 'not_connected', 'Connect a Google account first.')
    await db.batch([
      audit(db, c.var.viewer, { action: 'calendar.resynced', entity: 'calendar_account', entityId: '1' }),
      db.update(calendarAccount).set({ pausedUntil: null }),
      ...queueEverything(db, historyStart(c.var.business.timeZone, new Date()), true),
    ])
    return c.json({ ok: true })
  })

  .post('/left-behind/clear', owner, async (c) => {
    const db = database(c.env)
    await db.update(calendarAccount).set({ leftBehind: [] })
    return c.json({ ok: true })
  })

  // With no module, so an owner who switched calendar sync off can still take back the app's Google access.
  .post('/disconnect', allow({ role: 'owner' }), async (c) => {
    const db = database(c.env)
    const account = await db.select().from(calendarAccount).get()
    if (!account) return c.json({ ok: true })
    const token = await unseal(c.env.TOKEN_KEY, 'refresh', account.refreshToken)
    const revoked = token ? await revokeToken(c.env, token) : false
    await db.batch([
      db.delete(calendarAccount),
      // Nothing is queued while disconnected. Connecting again queues everyone from scratch.
      db.delete(syncOutbox),
      audit(db, c.var.viewer, { action: 'calendar.disconnected', entity: 'calendar_account', entityId: '1', detail: { email: account.email, revoked } }),
    ])
    return c.json({ ok: true })
  })
