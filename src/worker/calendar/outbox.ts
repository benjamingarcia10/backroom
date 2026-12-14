/**
 * Calendar sync, one way from the schedule to Google.
 *
 * A change that may alter someone's calendar writes a `sync_outbox` row in the
 * same batch as the change: one row per person or shift, which a later change
 * to the same subject bumps instead of duplicating. A row says only "look at
 * this again". The run that sends it reads what the schedule says now and
 * makes Google match, so running a row twice, or after a crash, or beside
 * another run, ends in the same calendars.
 *
 * No row is written while no Google account is connected. Connecting, and the
 * owner's Resync, queue everyone from scratch instead.
 */
import { eq, sql, type SQL } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { addDays, shiftInstants, todayIn, type IsoDate } from '../../shared/time.ts'
import type { Database } from '../db/client.ts'
import { database } from '../db/client.ts'
import { business, calendarAccount, calendarEvent, calendarLink, location, person, scheduleWeek, shift, syncOutbox } from '../db/schema.ts'
import { CalendarApi, SyncStop, Unavailable, calendarPath, createdCalendarSchema, type Answer } from './client.ts'
import { seal, unseal } from './crypto.ts'

type Statement = BatchItem<'sqlite'>

/** Google calls one cron run may make. The free plan allows 50 subrequests, and a run spends three on D1. */
export const RUN_CALLS = 40
/** Google calls a request may make after its answer has gone, for a change to show within seconds. */
export const TAIL_CALLS = 8
/** How far back Connect and Resync reach for published shifts. A later change to an older shift still syncs. */
export const SYNC_HISTORY_DAYS = 28
/** How long a run holds its rows. Longer than any run lasts, so two runs never send the same row at once. */
const LEASE_MS = 5 * 60_000
const RUN_MS = 25_000
/** A run gives up on Google after this many failures in a row, and leaves the rest for later. */
const FAILURES_BEFORE_PAUSE = 3

// ---- Writing rows -------------------------------------------------------

const connected = sql`EXISTS (SELECT 1 FROM calendar_account)`

/**
 * Inserts a row for each `(kind, id)` that `subjects` selects, or bumps the
 * row already there. The other columns take their defaults, written out
 * because an insert from a query names every column in table order.
 */
function enqueue(db: Database, subjects: SQL): Statement {
  return db
    .insert(syncOutbox)
    .select(sql`SELECT subjects.kind, subjects.id, 1, 0, '', NULL, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM (${subjects}) AS subjects WHERE true`)
    .onConflictDoUpdate({ target: [syncOutbox.kind, syncOutbox.subjectId], set: { generation: sql`sync_outbox.generation + 1` } })
}

/**
 * Queues a shift after the statement before it in the batch, when that
 * statement changed a row. Whether the week is published is read here, inside
 * the batch, so a week unpublished a moment earlier is seen. A draft shift is
 * queued only when it has an event to take away or is already queued.
 */
export function queueShiftIfChanged(db: Database, shiftId: string, weekId: string): Statement {
  return enqueue(
    db,
    sql`SELECT 'shift' AS kind, ${shiftId} AS id
      WHERE changes() > 0 AND ${connected} AND (
        EXISTS (SELECT 1 FROM schedule_week WHERE id = ${weekId} AND state = 'published')
        OR EXISTS (SELECT 1 FROM calendar_event WHERE shift_id = ${shiftId})
        OR EXISTS (SELECT 1 FROM sync_outbox WHERE kind = 'shift' AND subject_id = ${shiftId}))`,
  )
}

/** Queues every shift of a week after the statement before it changed the week, as publishing does. Binds one value however many shifts. */
export function queueWeekIfChanged(db: Database, weekId: string): Statement {
  return enqueue(db, sql`SELECT 'shift' AS kind, id FROM shift WHERE week_id = ${weekId} AND changes() > 0 AND ${connected}`)
}

/** Queues a person's calendar after the statement before it changed their row. */
export function queuePersonIfChanged(db: Database, personId: string): Statement {
  return enqueue(db, sql`SELECT 'person' AS kind, ${personId} AS id WHERE changes() > 0 AND ${connected}`)
}

/** The same, as plain D1, for a route that writes the person row with a prepared statement. */
export function queuePersonIfChangedRaw(d1: D1Database, personId: string): D1PreparedStatement {
  return d1
    .prepare(
      `INSERT INTO sync_outbox (kind, subject_id) SELECT 'person', ?1 WHERE changes() > 0 AND EXISTS (SELECT 1 FROM calendar_account)
       ON CONFLICT (kind, subject_id) DO UPDATE SET generation = sync_outbox.generation + 1`,
    )
    .bind(personId)
}

const publishedSince = (from: IsoDate) =>
  sql`SELECT shift.id AS id, shift.person_id AS person_id FROM shift JOIN schedule_week ON schedule_week.id = shift.week_id
    WHERE schedule_week.state = 'published' AND shift.date >= ${from}`

function queuePersonShifts(db: Database, personIds: string[], from: IsoDate): Statement {
  return enqueue(
    db,
    sql`SELECT 'shift' AS kind, id FROM (${publishedSince(from)}) WHERE person_id IN (SELECT value FROM json_each(${JSON.stringify(personIds)}))`,
  )
}

function queuePeople(db: Database, personIds: string[]): Statement {
  return enqueue(db, sql`SELECT 'person' AS kind, value AS id FROM json_each(${JSON.stringify(personIds)})`)
}

/**
 * Everything the calendars should hold, queued: every person on the team, or
 * with a calendar to remove, every published shift since `from`, and every
 * shift that has an event. `rebuild` also forgets what was sent, so each event
 * and each share is sent again, which repairs a calendar changed at Google.
 */
export function queueEverything(db: Database, from: IsoDate, rebuild: boolean): Statement[] {
  return [
    ...(rebuild ? [db.update(calendarEvent).set({ body: null }), db.update(calendarLink).set({ sharedWith: null, problem: null })] : []),
    enqueue(db, sql`SELECT 'person' AS kind, id FROM person WHERE state <> 'removed' OR id IN (SELECT person_id FROM calendar_link)`),
    enqueue(db, sql`SELECT 'shift' AS kind, id FROM (${publishedSince(from)}) UNION SELECT 'shift' AS kind, shift_id AS id FROM calendar_event`),
  ]
}

const QUEUEING_PATHS = /^\/api\/(schedule|trades|people|calendar)(\/|$)/

/** True for a request that may have queued calendar rows: a change to the schedule, a trade, the team, or the connection. */
export function mayQueueCalendarRows(request: Request): boolean {
  const path = new URL(request.url).pathname
  if (path === '/api/calendar/callback') return true
  return request.method !== 'GET' && request.method !== 'HEAD' && QUEUEING_PATHS.test(path)
}

export const historyStart = (timeZone: string, now: Date) => addDays(todayIn(timeZone, now), -SYNC_HISTORY_DAYS)

// ---- What goes to Google --------------------------------------------------

/**
 * The event id for a shift: its id's bytes in hex. Google takes 5 to 1024
 * characters from a to v and 0 to 9, and hex is inside that, so every shift
 * maps to one id in every calendar and a repeated insert cannot make a second
 * event.
 */
export function eventIdFor(shiftId: string): string {
  return [...new TextEncoder().encode(shiftId)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export interface BusinessInfo {
  name: string
  timeZone: string
}

export interface ShiftSubject {
  id: string
  personId: string
  date: IsoDate
  starts: number
  ends: number
  note: string | null
  weekState: 'draft' | 'published'
  locationName: string
  locationAddress: string | null
}

/** The event for a shift, as the JSON sent to Google. It holds only what the person can already see in the app. */
export function eventBody(subject: ShiftSubject, info: BusinessInfo): string {
  const { start, end } = shiftInstants(subject.date, subject.starts, subject.ends, info.timeZone)
  return JSON.stringify({
    summary: `Shift at ${subject.locationName}`,
    location: subject.locationAddress ? `${subject.locationName}, ${subject.locationAddress}` : subject.locationName,
    description: [info.name, subject.note].filter(Boolean).join('\n\n'),
    start: { dateTime: start.toISOString(), timeZone: info.timeZone },
    end: { dateTime: end.toISOString(), timeZone: info.timeZone },
    status: 'confirmed',
    transparency: 'opaque',
  })
}

export const calendarSummary = (info: BusinessInfo, displayName: string) => `${info.name} shifts · ${displayName}`

// ---- Sending rows -----------------------------------------------------------

interface Link {
  calendarId: string
  accountEmail: string
  summary: string
  sharedWith: string | null
  problem: 'address_refused' | null
}

interface PersonSubject {
  id: string
  email: string
  displayName: string
  state: 'invited' | 'active' | 'removed'
  link: Link | null
}

interface Claimed {
  kind: 'person' | 'shift'
  subjectId: string
  generation: number
  attempts: number
}

interface Retry {
  k: Claimed['kind']
  i: string
  at: string
  inc: 0 | 1
  err: string | null
}

/** What a run learned, stored in one batch at its end. */
class Results {
  placed: { s: string; c: string; b: string }[] = []
  removed: { s: string; c: string }[] = []
  forgotten: string[] = []
  links = new Map<string, Link | null>()
  /** Calendars a shift found gone. Only a person's own row may make a new one, so this asks it to look. */
  missing: { p: string; c: string }[] = []
  done: { k: Claimed['kind']; i: string; g: number }[] = []
  retries: Retry[] = []
  people = new Set<string>()
  shiftsOf = new Set<string>()
}

export interface DrainResult {
  /** Rows the run took on. */
  rows: number
  /** Requests sent to Google, the token refresh included. */
  calls: number
  synced: number
  retried: number
  /** Why the run stopped early, if it did. */
  stopped: SyncStop['kind'] | 'paused' | null
}

export interface DrainOptions {
  now?: Date
  calls?: number
}

const isGone = (answer: Answer) => answer.status === 404 || answer.status === 410
/** A calendar the account cannot reach any more: deleted by its owner, or made by another account. */
const isMissingCalendar = (answer: Answer) => answer.status === 404 || answer.status === 410 || answer.status === 403

class Rejected extends Error {
  constructor(status: number) {
    super(`google_rejected_${status}`)
  }
}

function backoff(now: Date, attempts: number, retryAfterSeconds: number | null): string {
  const minutes = Math.min(60, 2 ** attempts)
  return new Date(now.getTime() + Math.max(minutes * 60, retryAfterSeconds ?? 0) * 1000).toISOString()
}

/**
 * Sends up to `calls` Google requests' worth of queued changes. Safe to run at
 * any time, twice, or beside another run: rows are claimed with a lease, every
 * Google write names the id it means, and a row is removed only if nothing
 * changed it while it was being sent.
 */
export async function drainOutbox(env: Env, options: DrainOptions = {}): Promise<DrainResult> {
  const now = options.now ?? new Date()
  // Leases and retry times run from the later of the run's moment and the real one, so a run for a past moment
  // never hands out a lease that has already ended.
  const clock = new Date(Math.max(now.getTime(), Date.now()))
  const db = database(env)
  const run = crypto.randomUUID()
  const claimedRows = sql`SELECT subject_id FROM sync_outbox WHERE claim = ${run}`

  const [claimed, accounts, businesses, shifts, placements, people] = await db.batch([
    db
      .update(syncOutbox)
      .set({ claim: run, nextAttemptAt: new Date(clock.getTime() + LEASE_MS).toISOString() })
      .where(
        sql`(kind, subject_id) IN (
          SELECT kind, subject_id FROM sync_outbox WHERE next_attempt_at <= ${now.toISOString()}
          ORDER BY kind, next_attempt_at LIMIT ${options.calls ?? RUN_CALLS})
        AND EXISTS (SELECT 1 FROM calendar_account WHERE state = 'connected')
        AND EXISTS (SELECT 1 FROM business, json_each(business.modules) WHERE json_each.value = 'calendar_sync')`,
      )
      .returning({ kind: syncOutbox.kind, subjectId: syncOutbox.subjectId, generation: syncOutbox.generation, attempts: syncOutbox.attempts }),
    db.select().from(calendarAccount),
    db.select({ name: business.name, timeZone: business.timeZone }).from(business),
    db
      .select({
        id: shift.id,
        personId: shift.personId,
        date: shift.date,
        starts: shift.starts,
        ends: shift.ends,
        note: shift.note,
        weekState: scheduleWeek.state,
        locationName: location.name,
        locationAddress: location.address,
      })
      .from(shift)
      .innerJoin(scheduleWeek, eq(scheduleWeek.id, shift.weekId))
      .innerJoin(location, eq(location.id, scheduleWeek.locationId))
      .where(sql`${shift.id} IN (${claimedRows} AND kind = 'shift')`),
    db.select().from(calendarEvent).where(sql`${calendarEvent.shiftId} IN (${claimedRows} AND kind = 'shift')`),
    db
      .select({
        id: person.id,
        email: person.email,
        displayName: person.displayName,
        state: person.state,
        calendarId: calendarLink.calendarId,
        accountEmail: calendarLink.accountEmail,
        summary: calendarLink.summary,
        sharedWith: calendarLink.sharedWith,
        problem: calendarLink.problem,
      })
      .from(person)
      .leftJoin(calendarLink, eq(calendarLink.personId, person.id)),
  ])

  const result: DrainResult = { rows: claimed.length, calls: 0, synced: 0, retried: 0, stopped: null }
  const account = accounts[0]
  const info = businesses[0]
  if (claimed.length === 0 || !account || !info) return result

  const results = new Results()
  const refreshToken = await unseal(env.TOKEN_KEY, 'refresh', account.refreshToken)
  const accessToken = account.accessToken && (await unseal(env.TOKEN_KEY, 'access', account.accessToken))
  if (!refreshToken) {
    // TOKEN_KEY changed since the token was stored: only connecting again can help.
    await db.batch([db.update(calendarAccount).set({ state: 'reconnect' }), release(db, run)])
    return { ...result, stopped: 'revoked' }
  }
  const api = new CalendarApi(
    env,
    refreshToken,
    accessToken && account.accessExpiresAt ? { token: accessToken, expiresAt: new Date(account.accessExpiresAt) } : null,
    options.calls ?? RUN_CALLS,
    Date.now() + RUN_MS,
  )

  const peopleById = new Map<string, PersonSubject>(
    people.map((row) => [
      row.id,
      {
        id: row.id,
        email: row.email.toLowerCase(),
        displayName: row.displayName,
        state: row.state,
        link:
          row.calendarId && row.accountEmail && row.summary
            ? { calendarId: row.calendarId, accountEmail: row.accountEmail, summary: row.summary, sharedWith: row.sharedWith, problem: row.problem }
            : null,
      },
    ]),
  )
  const shiftsById = new Map(shifts.map((row) => [row.id, row as ShiftSubject]))
  const placed = new Map<string, Map<string, string | null>>()
  for (const row of placements) {
    const calendars = placed.get(row.shiftId) ?? new Map<string, string | null>()
    calendars.set(row.calendarId, row.body)
    placed.set(row.shiftId, calendars)
  }
  const accountEmail = account.email.toLowerCase()
  /** A person's calendar this run may put events in. */
  const usable = (subject: PersonSubject | undefined) => (subject?.link && subject.link.accountEmail === accountEmail ? subject.link : null)
  const broken = new Set<string>()

  const setLink = (subject: PersonSubject, link: Link | null) => {
    subject.link = link
    results.links.set(subject.id, link)
  }

  async function createCalendar(subject: PersonSubject): Promise<Link> {
    const summary = calendarSummary(info as BusinessInfo, subject.displayName)
    const answer = await api.call('POST', '/calendars', {
      summary,
      description: 'Your shifts, kept up to date by the schedule. Changes made here are replaced.',
      timeZone: (info as BusinessInfo).timeZone,
    })
    const created = createdCalendarSchema.safeParse(answer.body)
    if (answer.status !== 200 || !created.success) throw answer.status >= 400 ? new Rejected(answer.status) : new Unavailable()
    const previous = subject.link
    if (previous) {
      results.forgotten.push(previous.calendarId)
      for (const calendars of placed.values()) calendars.delete(previous.calendarId)
    }
    results.shiftsOf.add(subject.id)
    const link: Link = { calendarId: created.data.id, accountEmail, summary, sharedWith: null, problem: null }
    setLink(subject, link)
    return link
  }

  async function syncPerson(subject: PersonSubject | undefined, personId: string): Promise<void> {
    if (!subject || subject.state === 'removed') {
      const link = subject?.link
      if (link) {
        if (link.accountEmail === accountEmail) {
          const answer = await api.call('DELETE', calendarPath(link.calendarId))
          if (answer.status >= 300 && !isMissingCalendar(answer)) throw new Rejected(answer.status)
        }
        results.forgotten.push(link.calendarId)
      }
      if (subject) setLink(subject, null)
      else results.links.set(personId, null)
      return
    }

    let link = usable(subject)
    let recreated = false
    const summary = calendarSummary(info as BusinessInfo, subject.displayName)
    if (link && link.summary !== summary) {
      const answer = await api.call('PATCH', calendarPath(link.calendarId), { summary })
      if (isMissingCalendar(answer)) link = null
      else if (answer.status >= 300) throw new Rejected(answer.status)
      else setLink(subject, (link = { ...link, summary }))
    }
    if (!link) {
      link = await createCalendar(subject)
      recreated = true
    }
    if (subject.email === accountEmail || link.sharedWith === subject.email) return

    if (link.sharedWith) {
      const answer = await api.call('DELETE', calendarPath(link.calendarId, 'acl', `user:${link.sharedWith}`))
      if (answer.status >= 300 && !isGone(answer)) throw new Rejected(answer.status)
    }
    let answer = await api.call('POST', calendarPath(link.calendarId, 'acl'), { role: 'reader', scope: { type: 'user', value: subject.email } })
    if (isMissingCalendar(answer) && !recreated) {
      link = await createCalendar(subject)
      answer = await api.call('POST', calendarPath(link.calendarId, 'acl'), { role: 'reader', scope: { type: 'user', value: subject.email } })
    }
    if (answer.status === 400) setLink(subject, { ...link, sharedWith: null, problem: 'address_refused' })
    else if (answer.status >= 300) throw new Rejected(answer.status)
    else setLink(subject, { ...link, sharedWith: subject.email, problem: null })
  }

  interface Plan {
    eventId: string
    /** Calendars that hold an event the shift should no longer have there. */
    stale: string[]
    target: { calendarId: string; body: string; sent: string | null | undefined } | null
  }

  /** Where a shift's event belongs now, from the schedule alone. Null when its person's calendar must be made first. */
  function planShift(id: string): Plan | null {
    const subject = shiftsById.get(id)
    const owner = subject ? peopleById.get(subject.personId) : undefined
    const calendars = placed.get(id) ?? new Map<string, string | null>()
    let target: Plan['target'] = null
    if (subject && subject.weekState === 'published' && owner && owner.state !== 'removed') {
      const link = usable(owner)
      if (!link || broken.has(owner.id)) {
        results.people.add(owner.id)
        return null
      }
      target = { calendarId: link.calendarId, body: eventBody(subject, info as BusinessInfo), sent: calendars.get(link.calendarId) }
    }
    return { eventId: eventIdFor(id), stale: [...calendars.keys()].filter((calendarId) => calendarId !== target?.calendarId), target }
  }

  async function syncShift(id: string, plan: Plan): Promise<'done' | 'later'> {
    for (const calendarId of plan.stale) {
      const answer = await api.call('DELETE', calendarPath(calendarId, 'events', plan.eventId))
      if (answer.status >= 300 && !isMissingCalendar(answer)) throw new Rejected(answer.status)
      results.removed.push({ s: id, c: calendarId })
    }
    const target = plan.target
    if (!target || target.sent === target.body) return 'done'

    const event = JSON.parse(target.body) as Record<string, unknown>
    const put = () => api.call('PUT', calendarPath(target.calendarId, 'events', plan.eventId), event)
    const insert = () => api.call('POST', calendarPath(target.calendarId, 'events'), { ...event, id: plan.eventId })
    // A known event is updated; a new one inserted. Either way the other answers the case the first missed.
    let answer = target.sent === undefined ? await insert() : await put()
    if (answer.status === 409) answer = await put()
    else if (answer.status === 404 && target.sent !== undefined) answer = await insert()
    if (isMissingCalendar(answer)) {
      const owner = peopleById.get((shiftsById.get(id) as ShiftSubject).personId) as PersonSubject
      broken.add(owner.id)
      results.people.add(owner.id)
      results.missing.push({ p: owner.id, c: target.calendarId })
      return 'later'
    }
    if (answer.status >= 300) throw new Rejected(answer.status)
    results.placed.push({ s: id, c: target.calendarId, b: target.body })
    return 'done'
  }

  /** Once Google stops the run, or fails too often, the rest of the rows wait without counting an attempt. */
  const progress = { failuresInARow: 0, stop: null as SyncStop | null, pauseUntil: null as string | null }

  async function attempt(row: Claimed, work: () => Promise<'done' | 'later'>) {
    const waitUntil = progress.stop ? (progress.stop.retryAt?.toISOString() ?? '') : progress.pauseUntil
    if (waitUntil !== null) {
      results.retries.push({ k: row.kind, i: row.subjectId, at: waitUntil, inc: 0, err: null })
      return
    }
    try {
      const outcome = await work()
      progress.failuresInARow = 0
      if (outcome === 'done') {
        results.done.push({ k: row.kind, i: row.subjectId, g: row.generation })
        result.synced += 1
      } else {
        results.retries.push({ k: row.kind, i: row.subjectId, at: '', inc: 0, err: null })
      }
    } catch (error) {
      if (error instanceof SyncStop) {
        progress.stop = error
        result.stopped = error.kind
        results.retries.push({ k: row.kind, i: row.subjectId, at: error.retryAt?.toISOString() ?? '', inc: 0, err: null })
        return
      }
      const unavailable = error instanceof Unavailable
      if (!unavailable && !(error instanceof Rejected)) throw error
      result.retried += 1
      const at = backoff(clock, row.attempts, unavailable ? error.retryAfterSeconds : null)
      results.retries.push({ k: row.kind, i: row.subjectId, at, inc: 1, err: unavailable ? 'google_unavailable' : error.message })
      progress.failuresInARow += 1
      if (progress.failuresInARow >= FAILURES_BEFORE_PAUSE) {
        progress.pauseUntil = at
        result.stopped = 'paused'
      }
    }
  }

  const rows = claimed as Claimed[]
  for (const row of rows.filter((candidate) => candidate.kind === 'person')) {
    await attempt(row, async () => {
      await syncPerson(peopleById.get(row.subjectId), row.subjectId)
      return 'done'
    })
  }

  const shiftRows = rows.filter((candidate) => candidate.kind === 'shift')
  const plans = new Map(shiftRows.map((row) => [row.subjectId, planShift(row.subjectId)]))
  const intents = [...plans]
    .flatMap(([id, plan]) => (plan?.target && plan.target.sent === undefined ? [{ s: id, c: plan.target.calendarId }] : []))
  if (intents.length > 0 && !progress.stop && !progress.pauseUntil) {
    // Recorded before the insert, so an event made by a run that then crashes is still known and can be removed.
    await db
      .insert(calendarEvent)
      .select(sql`SELECT value ->> 's', value ->> 'c', NULL FROM json_each(${asJson(intents)}) WHERE true`)
      .onConflictDoNothing()
  }
  for (const row of shiftRows) {
    const plan = plans.get(row.subjectId)
    await attempt(row, () => (plan ? syncShift(row.subjectId, plan) : Promise.resolve('later')))
  }

  result.calls = api.calls
  const accountUpdate =
    progress.stop?.kind === 'revoked'
      ? db.update(calendarAccount).set({ state: 'reconnect' })
      : api.refreshed
        ? db.update(calendarAccount).set({
            accessToken: await seal(env.TOKEN_KEY, 'access', api.refreshed.token),
            accessExpiresAt: api.refreshed.expiresAt.toISOString(),
          })
        : null
  const statements: Statement[] = [...storeResults(db, run, results, historyStart(info.timeZone, now))]
  if (accountUpdate) statements.push(accountUpdate)
  statements.push(release(db, run))
  await db.batch(statements as [Statement, ...Statement[]])
  return result
}

const asJson = (value: unknown) => JSON.stringify(value)
const utcNow = sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`

function storeResults(db: Database, run: string, results: Results, from: IsoDate): Statement[] {
  const statements: Statement[] = []
  if (results.removed.length > 0) {
    statements.push(
      db.delete(calendarEvent).where(sql`(shift_id, calendar_id) IN (SELECT value ->> 's', value ->> 'c' FROM json_each(${asJson(results.removed)}))`),
    )
  }
  if (results.forgotten.length > 0) {
    statements.push(db.delete(calendarEvent).where(sql`calendar_id IN (SELECT value FROM json_each(${asJson(results.forgotten)}))`))
  }
  if (results.placed.length > 0) {
    statements.push(
      db
        .insert(calendarEvent)
        .select(sql`SELECT value ->> 's', value ->> 'c', value ->> 'b' FROM json_each(${asJson(results.placed)}) WHERE true`)
        .onConflictDoUpdate({ target: [calendarEvent.shiftId, calendarEvent.calendarId], set: { body: sql`excluded.body` } }),
    )
  }
  const links = [...results.links]
  const dropped = links.filter(([, link]) => link === null).map(([personId]) => personId)
  const kept = links.flatMap(([personId, link]) => (link ? [{ p: personId, ...link }] : []))
  if (dropped.length > 0) {
    statements.push(db.delete(calendarLink).where(sql`person_id IN (SELECT value FROM json_each(${asJson(dropped)}))`))
  }
  if (kept.length > 0) {
    statements.push(
      db
        .insert(calendarLink)
        .select(
          sql`SELECT value ->> 'p', value ->> 'accountEmail', value ->> 'calendarId', value ->> 'summary', value ->> 'sharedWith', value ->> 'problem', ${utcNow}
            FROM json_each(${asJson(kept)}) WHERE value ->> 'p' IN (SELECT id FROM person)`,
        )
        .onConflictDoUpdate({
          target: calendarLink.personId,
          set: {
            accountEmail: sql`excluded.account_email`,
            calendarId: sql`excluded.calendar_id`,
            summary: sql`excluded.summary`,
            sharedWith: sql`excluded.shared_with`,
            problem: sql`excluded.problem`,
            updatedAt: sql`excluded.updated_at`,
          },
        }),
    )
  }
  if (results.missing.length > 0) {
    // Names the calendar that was found gone, so a calendar another run has made since is left alone.
    statements.push(
      db
        .update(calendarLink)
        .set({ sharedWith: null })
        .where(sql`(person_id, calendar_id) IN (SELECT value ->> 'p', value ->> 'c' FROM json_each(${asJson(results.missing)}))`),
    )
  }
  if (results.done.length > 0) {
    statements.push(
      db
        .delete(syncOutbox)
        .where(
          sql`claim = ${run} AND (kind, subject_id, generation) IN (SELECT value ->> 'k', value ->> 'i', value ->> 'g' FROM json_each(${asJson(results.done)}))`,
        ),
    )
  }
  if (results.retries.length > 0) {
    const retries = asJson(results.retries)
    const field = (name: string) =>
      sql`(SELECT value ->> ${name} FROM json_each(${retries}) WHERE value ->> 'k' = sync_outbox.kind AND value ->> 'i' = sync_outbox.subject_id)`
    statements.push(
      db
        .update(syncOutbox)
        .set({
          claim: null,
          nextAttemptAt: field('at'),
          attempts: sql`attempts + ${field('inc')}`,
          lastError: sql`coalesce(${field('err')}, last_error)`,
        })
        .where(sql`claim = ${run} AND (kind, subject_id) IN (SELECT value ->> 'k', value ->> 'i' FROM json_each(${retries}))`),
    )
  }
  if (results.people.size > 0) statements.push(queuePeople(db, [...results.people]))
  if (results.shiftsOf.size > 0) statements.push(queuePersonShifts(db, [...results.shiftsOf], from))
  return statements
}

/** Lets go of whatever the run still holds: rows changed while they were sent, which are due again at once. */
function release(db: Database, run: string): Statement {
  return db.update(syncOutbox).set({ claim: null, nextAttemptAt: '', attempts: 0, lastError: null }).where(eq(syncOutbox.claim, run))
}
