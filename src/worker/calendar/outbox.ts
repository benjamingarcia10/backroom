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

/** Google calls one cron tick may make. Ticks come every minute; `cron.ts` counts the busiest tick's subrequests. */
export const RUN_CALLS = 15
/** Attempts before a row stops and waits for the owner. The backoff between them adds up to about four hours. */
export const MAX_ATTEMPTS = 10
/** How far back Connect and Resync reach for published shifts. A later change to an older shift still syncs. */
export const SYNC_HISTORY_DAYS = 28
/** How long a run holds its rows. Longer than any run lasts, so two runs never send the same row at once. */
const LEASE_MS = 5 * 60_000
const RUN_MS = 25_000
/** A run gives up on Google after this many failures in a row, and leaves the rest for later. */
const FAILURES_BEFORE_PAUSE = 3

// ---- Writing rows -------------------------------------------------------

const connected = sql`EXISTS (SELECT 1 FROM calendar_account)`
/** Sending happens only while Google accepts the app, is not paused for an outage or a rate limit, and the module is on. */
const sendingAt = (now: string) => sql`EXISTS (SELECT 1 FROM calendar_account WHERE state = 'connected' AND (paused_until IS NULL OR paused_until <= ${now}))
  AND EXISTS (SELECT 1 FROM business, json_each(business.modules) WHERE json_each.value = 'calendar_sync')`

/**
 * What queuing does to a row already there. Each bumps its generation.
 * `look` does only that. `change` also gives a row that stopped after its
 * last attempt a fresh start, because a new change deserves a new try.
 * `restart` makes every row no run holds due now with a fresh count: the
 * owner reconnected or pressed Resync, or the calendar a row waited on is ready.
 */
type Requeue = 'look' | 'change' | 'restart'

/**
 * Inserts a row for each `(kind, id)` that `subjects` selects, or requeues the
 * row already there. The other columns take their defaults, written out
 * because an insert from a query names every column in table order.
 */
function enqueue(db: Database, subjects: SQL, requeue: Requeue = 'change'): Statement {
  const fresh = { look: sql`false`, change: sql`sync_outbox.failed_at IS NOT NULL`, restart: sql`sync_outbox.claim IS NULL` }[requeue]
  return db
    .insert(syncOutbox)
    .select(sql`SELECT subjects.kind, subjects.id, 1, 0, '', NULL, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL FROM (${subjects}) AS subjects WHERE true`)
    .onConflictDoUpdate({
      target: [syncOutbox.kind, syncOutbox.subjectId],
      set: {
        generation: sql`sync_outbox.generation + 1`,
        attempts: sql`CASE WHEN ${fresh} THEN 0 ELSE sync_outbox.attempts END`,
        nextAttemptAt: sql`CASE WHEN ${fresh} THEN '' ELSE sync_outbox.next_attempt_at END`,
        lastError: sql`CASE WHEN ${fresh} THEN NULL ELSE sync_outbox.last_error END`,
        failedAt: sql`CASE WHEN ${fresh} THEN NULL ELSE sync_outbox.failed_at END`,
      },
    })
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

/**
 * Queues the imported shifts dated `from` or later in a published week. An
 * import of past history therefore queues nothing: only an upcoming shift ever
 * reaches a calendar. The ids are fresh, so a shift the import found already
 * there is not among them.
 */
export function queueImportedShifts(db: Database, shiftIds: readonly string[], from: IsoDate): Statement {
  return enqueue(
    db,
    sql`SELECT 'shift' AS kind, shift.id AS id FROM shift JOIN schedule_week ON schedule_week.id = shift.week_id
      WHERE shift.id IN (SELECT value FROM json_each(${JSON.stringify(shiftIds)}))
        AND shift.date >= ${from} AND schedule_week.state = 'published' AND ${connected}`,
  )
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
       ON CONFLICT (kind, subject_id) DO UPDATE SET generation = generation + 1,
         attempts = CASE WHEN failed_at IS NULL THEN attempts ELSE 0 END,
         next_attempt_at = CASE WHEN failed_at IS NULL THEN next_attempt_at ELSE '' END,
         last_error = CASE WHEN failed_at IS NULL THEN last_error ELSE NULL END,
         failed_at = NULL`,
    )
    .bind(personId)
}

const publishedSince = (from: IsoDate) =>
  sql`SELECT shift.id AS id, shift.person_id AS person_id, schedule_week.location_id AS location_id
    FROM shift JOIN schedule_week ON schedule_week.id = shift.week_id
    WHERE schedule_week.state = 'published' AND shift.date >= ${from}`

/** The shifts of people whose calendar was just made, which may have been waiting for it. */
function queuePersonShifts(db: Database, personIds: string[], from: IsoDate): Statement {
  return enqueue(
    db,
    sql`SELECT 'shift' AS kind, id FROM (${publishedSince(from)}) WHERE person_id IN (SELECT value FROM json_each(${JSON.stringify(personIds)}))`,
    'restart',
  )
}

function queuePeople(db: Database, personIds: string[]): Statement {
  return enqueue(db, sql`SELECT 'person' AS kind, value AS id FROM json_each(${JSON.stringify(personIds)})`, 'look')
}

/**
 * Put before a business save in the same batch, so it compares with the
 * values being replaced. Every event shows the business name and its times
 * depend on the time zone, so a change to either queues each published shift
 * from `from` on. A new name also renames every calendar. Events before
 * `from` keep the old values: those shifts are over. `saves` is the save's own
 * condition, so a save it refuses queues nothing.
 */
export function queueBusinessChange(db: Database, next: BusinessInfo, from: IsoDate, saves: SQL): [Statement, Statement] {
  return [
    enqueue(
      db,
      sql`SELECT 'shift' AS kind, id FROM (${publishedSince(from)})
        WHERE ${connected} AND EXISTS (SELECT 1 FROM business WHERE (name IS NOT ${next.name} OR time_zone IS NOT ${next.timeZone}) AND (${saves}))`,
    ),
    enqueue(
      db,
      sql`SELECT 'person' AS kind, person_id AS id FROM calendar_link WHERE ${connected} AND EXISTS (SELECT 1 FROM business WHERE name IS NOT ${next.name} AND (${saves}))`,
    ),
  ]
}

/** Put before a location save in the same batch: a new name or address queues that location's published shifts from `from` on. */
export function queueLocationChange(db: Database, locationId: string, next: { name: string; address: string | null }, from: IsoDate): Statement {
  return enqueue(
    db,
    sql`SELECT 'shift' AS kind, id FROM (${publishedSince(from)})
      WHERE location_id = ${locationId} AND ${connected}
        AND EXISTS (SELECT 1 FROM location WHERE id = ${locationId} AND (name IS NOT ${next.name} OR address IS NOT ${next.address}))`,
  )
}

/**
 * Everything the calendars should hold, queued: every person on the team, or
 * with a calendar to remove, every published shift since `from`, and every
 * shift that has an event. Rows that stopped or wait start again. `rebuild`
 * also forgets what was sent, so each event and each share is sent again,
 * which repairs a calendar changed at Google.
 */
export function queueEverything(db: Database, from: IsoDate, rebuild: boolean): Statement[] {
  return [
    ...(rebuild ? [db.update(calendarEvent).set({ body: null }), db.update(calendarLink).set({ sharedWith: null, problem: null })] : []),
    enqueue(db, sql`SELECT 'person' AS kind, id FROM person WHERE state <> 'removed' OR id IN (SELECT person_id FROM calendar_link)`, 'restart'),
    enqueue(db, sql`SELECT 'shift' AS kind, id FROM (${publishedSince(from)}) UNION SELECT 'shift' AS kind, shift_id AS id FROM calendar_event`, 'restart'),
  ]
}

export const historyStart = (timeZone: string, now: Date) => addDays(todayIn(timeZone, now), -SYNC_HISTORY_DAYS)

// ---- What goes to Google --------------------------------------------------

const hex = (value: string) => [...new TextEncoder().encode(value)].map((byte) => byte.toString(16).padStart(2, '0')).join('')

/**
 * The event id for a shift in one calendar: the shift id's bytes in hex, then
 * `v`, then the calendar id's. Google takes 5 to 1024 characters from a to v
 * and 0 to 9; hex is inside that and `v` is not hex, so the parts never blur.
 * In one calendar the id is fixed, so a repeated insert cannot make a second
 * event. Across calendars it differs, so a shift that moves to someone else,
 * or a calendar made again, never meets an id Google holds elsewhere.
 */
export function eventIdFor(shiftId: string, calendarId: string): string {
  return `${hex(shiftId)}v${hex(calendarId)}`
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
  /** 1 when this was the row's last attempt. */
  park: 0 | 1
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

/** Google refused a request in a way a retry may not fix. Its message is the reason the owner sees. */
class Rejected extends Error {}

/** A 403 here is never a rate limit, which `CalendarApi` stops on: the account lacks a permission. */
const rejected = (status: number) => new Rejected(status === 403 ? 'google_forbidden' : `google_rejected_${status}`)

/** Why a row waits for its person's calendar, as `last_error`. */
const CALENDAR_MISSING = 'calendar_missing'
/** Why a row waits for Google to answer again, as `last_error`. Such a row never stops. */
const GOOGLE_UNAVAILABLE = 'google_unavailable'

function backoff(now: Date, attempts: number, retryAfterSeconds: number | null): string {
  const minutes = Math.min(60, 2 ** attempts)
  return new Date(now.getTime() + Math.max(minutes * 60, retryAfterSeconds ?? 0) * 1000).toISOString()
}

type Outcome = 'done' | { waitFor: string }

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
  const due = sql`failed_at IS NULL AND next_attempt_at <= ${now.toISOString()}`
  const sending = sendingAt(now.toISOString())

  // Most ticks find nothing to send: one read, and no write.
  const anything = await db.select({ one: sql<number>`1` }).from(syncOutbox).where(sql`${due} AND ${sending}`).limit(1)
  if (anything.length === 0) return { rows: 0, calls: 0, synced: 0, retried: 0, stopped: null }

  const [claimed, accounts, businesses, shifts, placements, people] = await db.batch([
    db
      .update(syncOutbox)
      .set({ claim: run, nextAttemptAt: new Date(clock.getTime() + LEASE_MS).toISOString() })
      .where(
        sql`(kind, subject_id) IN (
          SELECT kind, subject_id FROM sync_outbox WHERE ${due} ORDER BY kind, next_attempt_at LIMIT ${options.calls ?? RUN_CALLS})
        AND ${sending}`,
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
        stopped: sql<number>`EXISTS (SELECT 1 FROM sync_outbox WHERE kind = 'person' AND subject_id = ${person.id} AND failed_at IS NOT NULL)`,
      })
      .from(person)
      .leftJoin(calendarLink, eq(calendarLink.personId, person.id))
      .where(
        sql`${person.id} IN (${claimedRows} AND kind = 'person')
          OR ${person.id} IN (SELECT person_id FROM shift WHERE id IN (${claimedRows} AND kind = 'shift'))`,
      ),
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
    if (answer.status !== 200 || !created.success) throw answer.status >= 400 ? rejected(answer.status) : new Unavailable()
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
          if (answer.status >= 300 && !isGone(answer)) throw rejected(answer.status)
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
      if (isGone(answer)) link = null
      else if (answer.status >= 300) throw rejected(answer.status)
      else setLink(subject, (link = { ...link, summary }))
    }
    if (!link) {
      link = await createCalendar(subject)
      recreated = true
    }
    if (subject.email === accountEmail || link.sharedWith === subject.email) return

    if (link.sharedWith) {
      const answer = await api.call('DELETE', calendarPath(link.calendarId, 'acl', `user:${link.sharedWith}`))
      if (answer.status >= 300 && !isGone(answer)) throw rejected(answer.status)
    }
    let answer = await api.call('POST', calendarPath(link.calendarId, 'acl'), { role: 'reader', scope: { type: 'user', value: subject.email } })
    if (isGone(answer) && !recreated) {
      link = await createCalendar(subject)
      answer = await api.call('POST', calendarPath(link.calendarId, 'acl'), { role: 'reader', scope: { type: 'user', value: subject.email } })
    }
    if (answer.status === 400) setLink(subject, { ...link, sharedWith: null, problem: 'address_refused' })
    else if (answer.status >= 300) throw rejected(answer.status)
    else setLink(subject, { ...link, sharedWith: subject.email, problem: null })
  }

  interface Plan {
    /** Calendars that hold an event the shift should no longer have there. */
    stale: string[]
    target: { calendarId: string; body: string; sent: string | null | undefined } | null
  }

  /** Where a shift's event belongs now, from the schedule alone, or the person whose calendar must be made first. */
  function planShift(id: string): Plan | { waitFor: string } {
    const subject = shiftsById.get(id)
    const owner = subject ? peopleById.get(subject.personId) : undefined
    const calendars = placed.get(id) ?? new Map<string, string | null>()
    let target: Plan['target'] = null
    if (subject && subject.weekState === 'published' && owner && owner.state !== 'removed') {
      const link = usable(owner)
      if (!link || broken.has(owner.id)) {
        results.people.add(owner.id)
        return { waitFor: owner.id }
      }
      target = { calendarId: link.calendarId, body: eventBody(subject, info as BusinessInfo), sent: calendars.get(link.calendarId) }
    }
    return { stale: [...calendars.keys()].filter((calendarId) => calendarId !== target?.calendarId), target }
  }

  async function syncShift(id: string, plan: Plan): Promise<Outcome> {
    for (const calendarId of plan.stale) {
      const answer = await api.call('DELETE', calendarPath(calendarId, 'events', eventIdFor(id, calendarId)))
      if (answer.status >= 300 && !isGone(answer)) throw rejected(answer.status)
      results.removed.push({ s: id, c: calendarId })
    }
    const target = plan.target
    if (!target || target.sent === target.body) return 'done'

    const eventId = eventIdFor(id, target.calendarId)
    const event = JSON.parse(target.body) as Record<string, unknown>
    const put = () => api.call('PUT', calendarPath(target.calendarId, 'events', eventId), event)
    const insert = () => api.call('POST', calendarPath(target.calendarId, 'events'), { ...event, id: eventId })
    // A known event is updated; a new one inserted. Either way the other answers the case the first missed.
    let answer = target.sent === undefined ? await insert() : await put()
    if (isGone(answer) && target.sent !== undefined) answer = await insert()
    if (answer.status === 409) {
      // The id is taken in this calendar, by this event or one deleted earlier, which an update brings back.
      answer = await put()
      if (isGone(answer)) throw new Rejected('event_conflict')
    }
    if (isGone(answer)) {
      const owner = peopleById.get((shiftsById.get(id) as ShiftSubject).personId) as PersonSubject
      broken.add(owner.id)
      results.people.add(owner.id)
      results.missing.push({ p: owner.id, c: target.calendarId })
      return { waitFor: owner.id }
    }
    if (answer.status >= 300) throw rejected(answer.status)
    results.placed.push({ s: id, c: target.calendarId, b: target.body })
    return 'done'
  }

  /** Once Google stops the run, or is down too often in a row, the rest of the rows wait without counting an attempt. */
  const progress = { outagesInARow: 0, stop: null as SyncStop | null, pauseUntil: null as string | null }
  /** When each person row of this run is due again, so a shift waiting on that person does not come back sooner. */
  const personDue = new Map<string, string>()
  /** People whose own row has stopped: no calendar comes for them until the owner acts. */
  const personStopped = new Set(people.filter((row) => row.stopped).map((row) => row.id))

  /**
   * Every failed attempt counts, with its reason, which also grows the backoff. Only a failure that waiting
   * cannot heal stops the row after its last attempt; Google being down keeps it retrying at the cap for
   * as long as it takes. A stop counts nothing.
   */
  function retry(row: Claimed, at: string, error: string | null, heals: boolean) {
    const park = error !== null && !heals && row.attempts + 1 >= MAX_ATTEMPTS
    results.retries.push({ k: row.kind, i: row.subjectId, at, inc: error === null ? 0 : 1, err: error, park: park ? 1 : 0 })
    if (row.kind === 'person') {
      personDue.set(row.subjectId, at)
      if (park) personStopped.add(row.subjectId)
    }
    if (error !== null) result.retried += 1
  }

  async function attempt(row: Claimed, work: () => Promise<Outcome>) {
    const waitUntil = progress.stop ? (progress.stop.retryAt?.toISOString() ?? '') : progress.pauseUntil
    if (waitUntil !== null) return retry(row, waitUntil, null, true)
    try {
      const outcome = await work()
      progress.outagesInARow = 0
      if (outcome === 'done') {
        results.done.push({ k: row.kind, i: row.subjectId, g: row.generation })
        result.synced += 1
      } else {
        const own = backoff(clock, row.attempts, null)
        const theirs = personDue.get(outcome.waitFor) ?? ''
        const stopped = personStopped.has(outcome.waitFor)
        // A shift whose person's row stopped stops at once; one whose calendar is merely on its way waits.
        results.retries.push({ k: row.kind, i: row.subjectId, at: theirs > own ? theirs : own, inc: 1, err: CALENDAR_MISSING, park: stopped ? 1 : 0 })
        result.retried += 1
      }
    } catch (error) {
      if (error instanceof SyncStop) {
        progress.stop = error
        result.stopped = error.kind
        return retry(row, error.retryAt?.toISOString() ?? '', null, true)
      }
      if (error instanceof Unavailable) {
        const at = backoff(clock, row.attempts, error.retryAfterSeconds)
        retry(row, at, GOOGLE_UNAVAILABLE, true)
        progress.outagesInARow += 1
        if (progress.outagesInARow >= FAILURES_BEFORE_PAUSE) {
          progress.pauseUntil = at
          result.stopped = 'paused'
        }
        return
      }
      if (!(error instanceof Rejected)) throw error
      progress.outagesInARow = 0
      retry(row, backoff(clock, row.attempts, null), error.message, false)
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
  const intents = [...plans].flatMap(([id, plan]) =>
    'target' in plan && plan.target && plan.target.sent === undefined ? [{ s: id, c: plan.target.calendarId }] : [],
  )
  if (intents.length > 0 && !progress.stop && !progress.pauseUntil) {
    // Recorded before the insert, so an event made by a run that then crashes is still known and can be removed.
    await db
      .insert(calendarEvent)
      .select(sql`SELECT value ->> 's', value ->> 'c', NULL FROM json_each(${asJson(intents)}) WHERE true`)
      .onConflictDoNothing()
  }
  for (const row of shiftRows) {
    const plan = plans.get(row.subjectId) as Plan | { waitFor: string }
    await attempt(row, async () => ('waitFor' in plan ? plan : syncShift(row.subjectId, plan)))
  }

  result.calls = api.calls
  const accountChange: Partial<typeof calendarAccount.$inferInsert> = {}
  if (progress.stop?.kind === 'revoked') accountChange.state = 'reconnect'
  else if (api.refreshed) {
    accountChange.accessToken = await seal(env.TOKEN_KEY, 'access', api.refreshed.token)
    accountChange.accessExpiresAt = api.refreshed.expiresAt.toISOString()
  }
  // While Google is down or rate limiting, ticks before this time read once and send nothing.
  const pausedUntil = progress.pauseUntil ?? (progress.stop?.kind === 'rate_limited' ? (progress.stop.retryAt?.toISOString() ?? null) : null)
  if (pausedUntil) accountChange.pausedUntil = pausedUntil
  const statements: Statement[] = [...storeResults(db, run, results, historyStart(info.timeZone, now))]
  if (Object.keys(accountChange).length > 0) statements.push(db.update(calendarAccount).set(accountChange))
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
          failedAt: sql`CASE WHEN ${field('park')} = 1 THEN ${utcNow} END`,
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
