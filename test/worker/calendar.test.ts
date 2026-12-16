import { env } from 'cloudflare:workers'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeGoogleApp } from '../../scripts/fake-google-app.ts'
import type { CalendarConnectStart, CalendarStatusResponse, ShiftSaved, ShiftSummary, TradeSaved } from '../../src/shared/api.ts'
import { MODULES } from '../../src/shared/modules.ts'
import { addDays, todayIn, zonedInstant } from '../../src/shared/time.ts'
import { seal, unseal } from '../../src/worker/calendar/crypto.ts'
import { MAX_ATTEMPTS, drainOutbox, eventIdFor } from '../../src/worker/calendar/outbox.ts'
import { addPerson, auditActions, call, cookieFor, migrate, seedBusiness, signIn } from './support.ts'
import { ACCOUNT, calendarOf, eventOf, eventsOf, outboxCount, settle, useFakeGoogle } from './calendar-support.ts'

const MAIN = 'loc-main'
/** Mondays far ahead, and the business week starts on Monday. */
const WEEK = '2031-09-01'
const hour = (h: number) => h * 60

const fake = createFakeGoogleApp()
const cookies: Record<'owner' | 'manager' | 'staff' | 'taker' | 'otherOwner', string> = {
  owner: '',
  manager: '',
  staff: '',
  taker: '',
  otherOwner: '',
}
const STAFF = 'per-staff@example.com'
const TAKER = 'per-taker@example.com'
/** Another Google account the owner might connect instead. */
const OTHER_ACCOUNT = 'other-calendars@example.com'

const staffEventId = (shiftId: string) => eventIdFor(shiftId, calendarOf(fake, 'staff@example.com')?.id ?? '')
const queuedShifts = async () =>
  (await env.DB.prepare("SELECT subject_id FROM sync_outbox WHERE kind = 'shift'").all<{ subject_id: string }>()).results.map((row) => row.subject_id)
const liveGrants = (email: string) => Object.values(fake.state.grants).filter((grant) => grant.email === email && !grant.revoked)

function cookieFrom(response: Response, name: string): string {
  for (const header of response.headers.getSetCookie()) {
    const [pair = ''] = header.split(';')
    if (pair.startsWith(`${name}=`)) return pair
  }
  return ''
}

/**
 * Walks the connection the way a browser does: the app's start, the fake's consent page, then the app's callback.
 * `pendingName` sends the pending connection back under that cookie name, as a cookie planted by another subdomain would arrive.
 */
async function connectThroughGoogle(
  options: { email?: string; cookie?: string; finishAs?: string; tamperState?: boolean; cancel?: boolean; pendingName?: string } = {},
) {
  const cookie = options.cookie ?? cookies.owner
  const start = await call('/api/calendar/connect', { method: 'POST', cookie })
  expect(start.status).toBe(200)
  const authorize = new URL(((await start.clone().json()) as CalendarConnectStart).url)
  const page = await (await fetch(authorize)).text()
  const requestId = /name="request" value="([^"]+)"/.exec(page)?.[1] ?? ''
  const approval = options.cancel ? `cancel=1` : `email=${encodeURIComponent(options.email ?? ACCOUNT)}`
  const approved = await fetch(`http://fake/_approve?request=${requestId}&${approval}`, { redirect: 'manual' })
  const back = new URL(approved.headers.get('location') ?? '')
  if (options.tamperState) back.searchParams.set('state', 'not-the-state')
  const pending = cookieFrom(start, '__Host-backroom_calendar') || cookieFrom(start, 'backroom_calendar')
  const planted = options.pendingName ? `${options.pendingName}=${pending.split('=')[1]}` : pending
  const response = await call(`/api/calendar/callback${back.search}`, { cookie: `${options.finishAs ?? cookie}; ${planted}` })
  return { authorize, response }
}

const status = async (): Promise<CalendarStatusResponse> => (await call('/api/calendar', { cookie: cookies.owner })).json()

async function addShift(personId: string, date: string, fields: Record<string, unknown> = {}): Promise<ShiftSummary> {
  const response = await call('/api/schedule/shifts', {
    method: 'POST',
    cookie: cookies.manager,
    body: { locationId: MAIN, personId, date, starts: hour(9), ends: hour(17), override: true, ...fields },
  })
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(201)
  return ((await response.json()) as ShiftSaved).shift
}

async function editShift(shift: ShiftSummary, fields: Record<string, unknown>): Promise<ShiftSummary> {
  const response = await call(`/api/schedule/shifts/${shift.id}`, {
    method: 'PUT',
    cookie: cookies.manager,
    body: { personId: shift.personId, date: shift.date, starts: shift.starts, ends: shift.ends, note: shift.note, version: shift.version, override: true, ...fields },
  })
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(200)
  return ((await response.json()) as ShiftSaved).shift
}

async function publish(weekStart: string) {
  const response = await call('/api/schedule/weeks/publish', { method: 'POST', cookie: cookies.manager, body: { locationId: MAIN, weekStart } })
  expect(response.status).toBe(200)
}

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  cookies.owner = (await cookieFor('owner')) ?? ''
  cookies.manager = (await cookieFor('manager')) ?? ''
  cookies.staff = (await cookieFor('staff')) ?? ''
  await addPerson('taker@example.com', 'staff')
  cookies.taker = (await signIn('taker@example.com')).cookie ?? ''
  await addPerson('second-owner@example.com', 'owner')
  cookies.otherOwner = (await signIn('second-owner@example.com')).cookie ?? ''
  await env.DB.prepare("INSERT INTO location (id, name, address, position) VALUES ('loc-main', 'Main Street', '1 Main Street', 0)").run()
})

beforeEach(() => {
  useFakeGoogle(fake)
})

describe('the token', () => {
  it('is sealed with a fresh nonce, and opens only with the same key and purpose', async () => {
    const first = await seal('key-one', 'refresh', 'secret-refresh-token')
    const second = await seal('key-one', 'refresh', 'secret-refresh-token')
    expect(first).not.toBe(second)
    expect(first).not.toContain('secret')
    expect(await unseal('key-one', 'refresh', first)).toBe('secret-refresh-token')
    expect(await unseal('key-two', 'refresh', first)).toBeNull()
    expect(await unseal('key-one', 'access', first)).toBeNull()
    expect(await unseal('key-one', 'refresh', `${first.slice(0, -2)}AA`)).toBeNull()
  })
})

describe('while no Google account is connected', () => {
  it('schedules exactly as before and queues nothing', async () => {
    const shift = await addShift(STAFF, WEEK)
    await publish(WEEK)
    await editShift(shift, { starts: hour(10) })
    expect(await outboxCount()).toBe(0)
    expect((await status()).connection).toBeNull()
  })
})

describe('connecting the business account', () => {
  it('is for owners only', async () => {
    expect((await call('/api/calendar/connect', { method: 'POST', cookie: cookies.manager })).status).toBe(403)
    expect((await call('/api/calendar/connect', { method: 'POST', cookie: cookies.staff })).status).toBe(403)
    expect((await call('/api/calendar', { cookie: cookies.manager })).status).toBe(403)
    expect((await call('/api/calendar/resync', { method: 'POST', cookie: cookies.manager })).status).toBe(403)
  })

  it('ends at settings when the owner cancels at Google, and when the state does not match', async () => {
    expect((await connectThroughGoogle({ cancel: true })).response.headers.get('location')).toBe('/settings?calendar=cancelled#calendar')
    expect((await connectThroughGoogle({ tamperState: true })).response.headers.get('location')).toBe('/settings?calendar=expired#calendar')
    expect((await status()).connection).toBeNull()
  })

  it('keeps the pending connection in a cookie bound to this host, read and cleared under that name', async () => {
    const start = await call('/api/calendar/connect', { method: 'POST', cookie: cookies.owner })
    const header = start.headers.getSetCookie().find((value) => value.startsWith('__Host-backroom_calendar='))
    expect(header).toMatch(/; Path=\/(;|$)/i)
    expect(header).toMatch(/; Secure(;|$)/i)
    expect(header).not.toMatch(/Domain=/i)

    const { response } = await connectThroughGoogle({ cancel: true })
    const cleared = response.headers.getSetCookie().find((value) => value.startsWith('__Host-backroom_calendar='))
    expect(cleared).toMatch(/Max-Age=0/i)
    expect(cleared).toMatch(/; Path=\/(;|$)/i)
  })

  it('marks the pending connection Secure on a custom domain served over plain http too', async () => {
    const base = 'http://shop.example'
    const owner = (await signIn('owner@example.com', { base })).cookie ?? ''
    const start = await call('/api/calendar/connect', { method: 'POST', base, cookie: owner })
    expect(start.headers.getSetCookie().find((value) => value.startsWith('__Host-backroom_calendar='))).toMatch(/; Secure(;|$)/i)
  })

  it('ignores a pending connection without the prefix, as one planted by another subdomain arrives', async () => {
    expect((await connectThroughGoogle({ pendingName: 'backroom_calendar' })).response.headers.get('location')).toBe('/settings?calendar=expired#calendar')
    expect((await status()).connection).toBeNull()
  })

  it('refuses to finish for an owner other than the one who started', async () => {
    const { response } = await connectThroughGoogle({ finishAs: cookies.otherOwner })
    expect(response.headers.get('location')).toBe('/settings?calendar=expired#calendar')
    expect((await status()).connection).toBeNull()
  })

  it('refuses a consent with a calendar permission unticked, and gives the token back', async () => {
    fake.state.declinedScopes = ['https://www.googleapis.com/auth/calendar.acls']
    const { response } = await connectThroughGoogle()
    fake.state.declinedScopes = []
    expect(response.headers.get('location')).toBe('/settings?calendar=scopes#calendar')
    expect(Object.values(fake.state.grants).every((grant) => grant.revoked)).toBe(true)
    expect((await status()).connection).toBeNull()
  })

  it('asks Google for the two calendar permissions only, offline, with consent and PKCE', async () => {
    const { authorize, response } = await connectThroughGoogle()
    const params = authorize.searchParams
    expect(params.get('scope')?.split(' ').toSorted()).toEqual(
      ['email', 'https://www.googleapis.com/auth/calendar.acls', 'https://www.googleapis.com/auth/calendar.app.created', 'openid'].toSorted(),
    )
    expect(params.get('access_type')).toBe('offline')
    expect(params.get('prompt')).toContain('consent')
    expect(params.get('code_challenge_method')).toBe('S256')
    expect(params.get('redirect_uri')).toBe('https://backroom.test/api/calendar/callback')
    expect(response.headers.get('location')).toBe('/settings?calendar=connected#calendar')

    const body = await status()
    expect(body.connection).toMatchObject({ email: ACCOUNT, state: 'connected' })
    expect(await auditActions()).toContain('calendar.connected')
  })

  it('stores the refresh token sealed and never sends it to the browser', async () => {
    const [refresh] = Object.entries(fake.state.grants).find(([, grant]) => !grant.revoked) ?? []
    const stored = await env.DB.prepare('SELECT refresh_token, access_token FROM calendar_account').first<{ refresh_token: string; access_token: string }>()
    expect(refresh).toBeDefined()
    expect(stored?.refresh_token).not.toContain(refresh ?? '-')
    expect(await unseal(env.TOKEN_KEY, 'refresh', stored?.refresh_token ?? '')).toBe(refresh)
    const text = await (await call('/api/calendar', { cookie: cookies.owner })).text()
    expect(text).not.toContain('fake-refresh')
    expect(text).not.toContain('fake-access')
    const audits = await env.DB.prepare("SELECT detail FROM audit_event WHERE action LIKE 'calendar.%'").all<{ detail: string }>()
    expect(JSON.stringify(audits.results)).not.toContain('fake-')
  })

  it('gets a refresh token again from an account that consented before', async () => {
    const { response } = await connectThroughGoogle()
    expect(response.headers.get('location')).toBe('/settings?calendar=connected#calendar')
    expect(Object.values(fake.state.grants).filter((grant) => !grant.revoked).length).toBeGreaterThanOrEqual(2)
  })

  it('keeps the connection working when the same account reconnects with a calendar permission unticked', async () => {
    const live = liveGrants(ACCOUNT).length
    fake.state.declinedScopes = ['https://www.googleapis.com/auth/calendar.acls']
    const { response } = await connectThroughGoogle({ email: ACCOUNT })
    fake.state.declinedScopes = []
    expect(response.headers.get('location')).toBe('/settings?calendar=scopes#calendar')
    expect(liveGrants(ACCOUNT).length).toBeGreaterThanOrEqual(live)
    expect((await status()).connection).toMatchObject({ email: ACCOUNT, state: 'connected' })

    // The stored token still works: a run that must refresh it is not refused.
    await fake.fetch(new Request('http://fake/_expire', { method: 'POST' }))
    await env.DB.prepare("INSERT INTO sync_outbox (kind, subject_id) VALUES ('person', 'per-staff@example.com') ON CONFLICT DO NOTHING").run()
    expect((await drainOutbox(env)).stopped).not.toBe('revoked')
    expect((await status()).connection?.state).toBe('connected')
  })

  it('refuses an account that gives no lasting access, gives its token back, and keeps the connected account', async () => {
    const logged = vi.spyOn(console, 'error')
    fake.state.withholdRefreshToken = true
    await fake.fetch(new Request('http://fake/_fail', { method: 'POST', body: JSON.stringify({ status: 500, path: '/revoke', times: 1 }) }))
    const revokeFailed = await connectThroughGoogle({ email: OTHER_ACCOUNT })
    const revoked = await connectThroughGoogle({ email: OTHER_ACCOUNT })
    const sameAccount = await connectThroughGoogle({ email: ACCOUNT })
    fake.state.withholdRefreshToken = false

    for (const attempt of [revokeFailed, revoked, sameAccount]) {
      expect(attempt.response.headers.get('location')).toBe('/settings?calendar=no_refresh#calendar')
    }
    const others = Object.values(fake.state.accessTokens).filter((token) => token.email === OTHER_ACCOUNT)
    expect(others.length).toBeGreaterThan(0)
    expect(others.every((token) => token.revoked)).toBe(true)
    // Giving back a token of the connected account would end the connection too, so that one is kept.
    expect(liveGrants(ACCOUNT).length).toBeGreaterThan(0)
    expect((await status()).connection).toMatchObject({ email: ACCOUNT, state: 'connected' })
    expect(JSON.stringify(logged.mock.calls)).not.toContain('fake-')
    logged.mockRestore()
  })

  it('makes a calendar for each person and shares it read-only with them alone', async () => {
    await settle()
    const calendar = calendarOf(fake, 'staff@example.com')
    expect(calendar?.owner).toBe(ACCOUNT)
    expect(calendar?.summary).toBe('Test Shop shifts · staff')
    expect(calendar?.acl).toEqual({ 'user:staff@example.com': { role: 'reader', scope: { type: 'user', value: 'staff@example.com' } } })
    const body = await status()
    expect(body.people.find((entry) => entry.email === 'staff@example.com')).toMatchObject({ state: 'linked', problem: null })
    expect(body.pending).toBe(0)
  })
})

describe('what reaches each calendar', () => {
  const second = addDays(WEEK, 7)

  it('puts every shift of a week in its person calendar when the week is published, and no draft before', async () => {
    const monday = await addShift(STAFF, second, { note: 'Bring the float' })
    const tuesday = await addShift(TAKER, addDays(second, 1), { starts: hour(22), ends: hour(6) })
    await settle()
    expect(eventOf(fake, 'staff@example.com', monday.id)).toBeUndefined()
    expect(await outboxCount()).toBe(0)

    await publish(second)
    await settle()
    expect(eventOf(fake, 'staff@example.com', monday.id)).toEqual({
      id: staffEventId(monday.id),
      status: 'confirmed',
      summary: 'Shift at Main Street',
      location: 'Main Street, 1 Main Street',
      description: 'Test Shop\n\nBring the float',
      start: { dateTime: '2031-09-08T14:00:00.000Z', timeZone: 'America/Chicago' },
      end: { dateTime: '2031-09-08T22:00:00.000Z', timeZone: 'America/Chicago' },
      transparency: 'opaque',
    })
    expect(eventOf(fake, 'taker@example.com', tuesday.id)?.end?.dateTime).toBe('2031-09-10T11:00:00.000Z')
    // Each calendar holds only its own person's shifts.
    expect(eventOf(fake, 'taker@example.com', monday.id)).toBeUndefined()
  })

  it('changes the event when a shift changes, without a second event', async () => {
    const shift = await addShift(STAFF, addDays(second, 2))
    await settle()
    await editShift(shift, { starts: hour(11), ends: hour(15) })
    await settle()
    const events = eventsOf(fake, 'staff@example.com').filter((event) => event.id === staffEventId(shift.id))
    expect(events).toHaveLength(1)
    expect(events[0]?.start?.dateTime).toBe('2031-09-10T16:00:00.000Z')
  })

  it('moves the event when a shift moves to someone else', async () => {
    const shift = await addShift(STAFF, addDays(second, 3))
    await settle()
    await editShift(shift, { personId: TAKER })
    await settle()
    expect(eventOf(fake, 'staff@example.com', shift.id)).toBeUndefined()
    expect(eventOf(fake, 'taker@example.com', shift.id)).toBeDefined()
  })

  it('removes the event when the shift is deleted', async () => {
    const shift = await addShift(STAFF, addDays(second, 4))
    await settle()
    expect(eventOf(fake, 'staff@example.com', shift.id)).toBeDefined()
    const response = await call(`/api/schedule/shifts/${shift.id}?version=${shift.version}`, { method: 'DELETE', cookie: cookies.manager })
    expect(response.status).toBe(200)
    await settle()
    expect(eventOf(fake, 'staff@example.com', shift.id)).toBeUndefined()
  })

  it('queues nothing for a save that lost to another', async () => {
    const shift = await addShift(STAFF, addDays(second, 5))
    await settle()
    await editShift(shift, { starts: hour(8) })
    await settle()
    const stale = await call(`/api/schedule/shifts/${shift.id}`, {
      method: 'PUT',
      cookie: cookies.manager,
      body: { personId: STAFF, date: shift.date, starts: hour(12), ends: shift.ends, version: shift.version, override: true },
    })
    expect(stale.status).toBe(409)
    expect(await outboxCount()).toBe(0)
  })

  it('sends a copied week once it is published', async () => {
    const third = addDays(second, 7)
    const copied = await call('/api/schedule/weeks/copy', { method: 'POST', cookie: cookies.manager, body: { locationId: MAIN, weekStart: third } })
    expect(copied.status).toBe(200)
    await settle()
    const before = eventsOf(fake, 'staff@example.com').length
    await publish(third)
    await settle()
    const shifts = await env.DB.prepare("SELECT id FROM shift WHERE week_id = ?1 AND person_id = 'per-staff@example.com'")
      .bind(`${MAIN}_${third}`)
      .all<{ id: string }>()
    expect(shifts.results.length).toBeGreaterThan(0)
    expect(eventsOf(fake, 'staff@example.com').length).toBe(before + shifts.results.length)
  })

  it('moves the event from the giver to the taker when a trade is approved', async () => {
    const shift = await addShift(STAFF, addDays(second, 6))
    await settle()
    const offered = await call('/api/trades', { method: 'POST', cookie: cookies.staff, body: { shiftId: shift.id, toPersonId: TAKER } })
    expect(offered.status, await offered.clone().text()).toBe(201)
    const trade = (await offered.json()) as TradeSaved
    expect((await call(`/api/trades/${trade.id}/accept`, { method: 'POST', cookie: cookies.taker })).status).toBe(200)
    const approved = await call(`/api/trades/${trade.id}/approve`, { method: 'POST', cookie: cookies.manager, body: { override: true } })
    expect(approved.status, await approved.clone().text()).toBe(200)
    await settle()
    expect(eventOf(fake, 'staff@example.com', shift.id)).toBeUndefined()
    expect(eventOf(fake, 'taker@example.com', shift.id)).toBeDefined()
  })

  it('makes and shares a calendar for someone invited after connecting', async () => {
    const invited = await call('/api/people', { method: 'POST', cookie: cookies.manager, body: { email: 'new-hire@example.com', displayName: 'New Hire', role: 'staff' } })
    expect(invited.status).toBe(201)
    await settle()
    expect(calendarOf(fake, 'new-hire@example.com')?.acl['user:new-hire@example.com']?.role).toBe('reader')
  })

  it('deletes the calendar of someone who leaves the team', async () => {
    const invited = (await (
      await call('/api/people', { method: 'POST', cookie: cookies.manager, body: { email: 'leaver@example.com', displayName: 'Leaver', role: 'staff' } })
    ).json()) as { id: string }
    await settle()
    const calendar = calendarOf(fake, 'leaver@example.com')
    expect(calendar).toBeDefined()
    expect((await call(`/api/people/${invited.id}`, { method: 'DELETE', cookie: cookies.manager })).status).toBe(200)
    await settle()
    expect(fake.state.calendars[calendar?.id ?? '']).toBeUndefined()
  })
})

describe('settings that every event shows', () => {
  const week = addDays(WEEK, 21)
  const pastShift = 'per-past-shift'
  let upcoming: ShiftSummary
  const business = (fields: Record<string, unknown>) =>
    call('/api/settings/business', {
      method: 'PUT',
      cookie: cookies.owner,
      body: { name: 'Test Shop', timeZone: 'America/Chicago', weekStart: 1, payPeriod: 'biweekly', payPeriodAnchor: '2026-01-05', ...fields },
    })
  const mainStreet = (fields: Record<string, unknown>) =>
    call('/api/settings/locations/loc-main', { method: 'PUT', cookie: cookies.owner, body: { name: 'Main Street', address: '1 Main Street', hours: [], ...fields } })

  it('resend only the upcoming events of a renamed location', async () => {
    upcoming = await addShift(STAFF, week)
    await publish(week)
    await settle()
    // A published shift from two days ago, whose event was sent at the time.
    const past = addDays(todayIn('America/Chicago'), -2)
    await env.DB.batch([
      env.DB.prepare("INSERT INTO schedule_week (id, location_id, week_start, state) VALUES (?1, 'loc-main', ?2, 'published')").bind(`loc-main_${past}`, past),
      env.DB.prepare('INSERT INTO shift (id, week_id, person_id, date, starts, ends) VALUES (?1, ?2, ?3, ?4, 540, 1020)').bind(pastShift, `loc-main_${past}`, STAFF, past),
      env.DB.prepare("INSERT INTO calendar_event (shift_id, calendar_id, body) VALUES (?1, ?2, 'sent before')").bind(pastShift, calendarOf(fake, 'staff@example.com')?.id ?? ''),
    ])

    expect((await mainStreet({})).status).toBe(200)
    expect(await outboxCount(), 'a save that changes nothing queues nothing').toBe(0)

    expect((await mainStreet({ name: 'Main Street East', address: '2 Main Street' })).status).toBe(200)
    const queued = await queuedShifts()
    expect(queued).toContain(upcoming.id)
    expect(queued).not.toContain(pastShift)
    await settle()
    expect(eventOf(fake, 'staff@example.com', upcoming.id)).toMatchObject({ summary: 'Shift at Main Street East', location: 'Main Street East, 2 Main Street' })

    await mainStreet({})
    await settle()
  })

  it('resend every upcoming event at its new time when the time zone changes', async () => {
    expect((await business({})).status).toBe(200)
    expect(await outboxCount(), 'a save that changes nothing queues nothing').toBe(0)

    expect((await business({ timeZone: 'America/New_York' })).status).toBe(200)
    const queued = await queuedShifts()
    expect(queued).toContain(upcoming.id)
    expect(queued).not.toContain(pastShift)
    await settle()
    expect(eventOf(fake, 'staff@example.com', upcoming.id)?.start).toEqual({
      dateTime: zonedInstant(week, hour(9), 'America/New_York').toISOString(),
      timeZone: 'America/New_York',
    })

    await business({})
    await settle()
    expect(eventOf(fake, 'staff@example.com', upcoming.id)?.start?.dateTime).toBe(zonedInstant(week, hour(9), 'America/Chicago').toISOString())
  })

  it('resend every upcoming event and rename each calendar when the business is renamed', async () => {
    expect((await business({ name: 'Corner Shop' })).status).toBe(200)
    expect(await queuedShifts()).not.toContain(pastShift)
    await settle()
    expect(eventOf(fake, 'staff@example.com', upcoming.id)?.description).toBe('Corner Shop')
    expect(calendarOf(fake, 'staff@example.com')?.summary).toBe('Corner Shop shifts · staff')

    await business({})
    await settle()
    expect(calendarOf(fake, 'staff@example.com')?.summary).toBe('Test Shop shifts · staff')
  })
})

describe('resync and disconnect', () => {
  it('rebuilds a calendar its owner deleted at Google', async () => {
    const old = calendarOf(fake, 'staff@example.com')
    const count = Object.keys(old?.events ?? {}).length
    delete fake.state.calendars[old?.id ?? '']
    expect((await call('/api/calendar/resync', { method: 'POST', cookie: cookies.owner })).status).toBe(200)
    await settle()
    const rebuilt = calendarOf(fake, 'staff@example.com')
    expect(rebuilt?.id).not.toBe(old?.id)
    expect(eventsOf(fake, 'staff@example.com').length).toBeGreaterThan(0)
    expect(eventsOf(fake, 'staff@example.com').length).toBeLessThanOrEqual(count)
    expect(await auditActions()).toContain('calendar.resynced')
  })

  it('shows that Google stopped accepting the app, and keeps the changes for after reconnecting', async () => {
    for (const grant of Object.values(fake.state.grants)) grant.revoked = true
    for (const token of Object.values(fake.state.accessTokens)) token.expiresAt = 0
    const shift = await addShift(STAFF, addDays(WEEK, 14 + 1), { starts: hour(6), ends: hour(7) })
    await settle()
    expect((await status()).connection?.state).toBe('reconnect')
    expect(await outboxCount()).toBeGreaterThan(0)

    expect((await connectThroughGoogle()).response.headers.get('location')).toBe('/settings?calendar=connected#calendar')
    await settle()
    expect(eventOf(fake, 'staff@example.com', shift.id)).toBeDefined()
  })

  it('shows a person whose calendar Google keeps refusing, and Resync tries again', async () => {
    const invited = await call('/api/people', { method: 'POST', cookie: cookies.manager, body: { email: 'refused@example.com', displayName: 'Refused Person', role: 'staff' } })
    expect(invited.status).toBe(201)
    await fake.fetch(
      new Request('http://fake/_fail', { method: 'POST', body: JSON.stringify({ status: 403, reason: 'forbidden', method: 'POST', path: '/calendars', body: 'Refused Person' }) }),
    )
    for (let run = 1; run <= MAX_ATTEMPTS; run += 1) await drainOutbox(env, { now: new Date(Date.now() + run * 2 * 60 * 60_000) })
    const parked = await status()
    expect(parked.people.find((entry) => entry.email === 'refused@example.com')).toMatchObject({ state: 'failed', problem: 'google_forbidden' })
    expect(parked.failed).toBe(1)
    expect(parked.pending).toBe(0)

    await fake.fetch(new Request('http://fake/_recover', { method: 'POST' }))
    expect((await call('/api/calendar/resync', { method: 'POST', cookie: cookies.owner })).status).toBe(200)
    const retrying = await status()
    expect(retrying.failed).toBe(0)
    expect(retrying.people.find((entry) => entry.email === 'refused@example.com')?.state).toBe('waiting')
    await settle()
    expect((await status()).people.find((entry) => entry.email === 'refused@example.com')).toMatchObject({ state: 'linked', problem: null })
  })

  it('gives the previous account its token back when another account connects', async () => {
    expect(liveGrants(ACCOUNT).length).toBeGreaterThan(0)
    expect((await connectThroughGoogle({ email: OTHER_ACCOUNT })).response.headers.get('location')).toBe('/settings?calendar=connected#calendar')
    expect(liveGrants(ACCOUNT)).toHaveLength(0)
    expect(liveGrants(OTHER_ACCOUNT)).toHaveLength(1)
    expect((await status()).connection).toMatchObject({ email: OTHER_ACCOUNT, state: 'connected', leftBehind: [ACCOUNT] })

    // Reconnecting the same account leaves nothing new behind, and the owner can put the notice away.
    await connectThroughGoogle({ email: OTHER_ACCOUNT })
    expect((await status()).connection?.leftBehind).toEqual([ACCOUNT])
    expect((await call('/api/calendar/left-behind/clear', { method: 'POST', cookie: cookies.owner })).status).toBe(200)
    expect((await status()).connection?.leftBehind).toEqual([])
  })

  it('gives the token back to Google on disconnect, and then queues nothing', async () => {
    expect((await call('/api/calendar/disconnect', { method: 'POST', cookie: cookies.owner })).status).toBe(200)
    expect(Object.values(fake.state.grants).every((grant) => grant.revoked)).toBe(true)
    expect(await env.DB.prepare('SELECT count(*) AS n FROM calendar_account').first('n')).toBe(0)
    await addShift(STAFF, addDays(WEEK, 14 + 2))
    expect(await outboxCount()).toBe(0)
    expect(await auditActions()).toContain('calendar.disconnected')
  })

  it('still shows the owner the connected account while the module is off, and nothing else works', async () => {
    expect((await connectThroughGoogle()).response.headers.get('location')).toBe('/settings?calendar=connected#calendar')
    await seedBusiness(MODULES.filter((id) => id !== 'calendar_sync'))
    try {
      const response = await call('/api/calendar', { cookie: cookies.owner })
      expect(response.status).toBe(200)
      expect(((await response.json()) as CalendarStatusResponse).connection).toMatchObject({ email: ACCOUNT, state: 'connected' })
      expect((await call('/api/calendar', { cookie: cookies.manager })).status).toBe(403)
      expect((await call('/api/calendar/resync', { method: 'POST', cookie: cookies.owner })).status).toBe(404)
      expect((await call('/api/calendar/connect', { method: 'POST', cookie: cookies.owner })).status).toBe(404)
    } finally {
      await seedBusiness()
    }
  })

  it('lets the owner disconnect while the module is off, so Google access can still be taken back', async () => {
    expect((await connectThroughGoogle()).response.headers.get('location')).toBe('/settings?calendar=connected#calendar')
    await seedBusiness(MODULES.filter((id) => id !== 'calendar_sync'))
    try {
      expect((await call('/api/calendar/disconnect', { method: 'POST', cookie: cookies.manager })).status).toBe(403)
      expect((await call('/api/calendar/disconnect', { method: 'POST', cookie: cookies.owner })).status).toBe(200)
      expect(liveGrants(ACCOUNT)).toHaveLength(0)
      expect(await env.DB.prepare('SELECT count(*) AS n FROM calendar_account').first('n')).toBe(0)
    } finally {
      await seedBusiness()
    }
  })
})
