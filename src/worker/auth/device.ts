/**
 * Shared store devices, such as the tablet at the counter.
 *
 * A device is a session of its own kind. A manager enrols the browser they
 * are using for one location; the browser then holds a random token in an
 * HttpOnly cookie, the table holds a keyed hash of it, and the manager's own
 * session on that browser ends. The device can read what the guard lets it
 * read (`allow({ device })`) and nothing else. To record an action, a person
 * picks their name and enters their PIN, which lasts PIN_IDLE_SECONDS after
 * the last action and never past TURN_MAX_MINUTES after the PIN. A manager revokes the device from any other browser, and
 * its next request is signed out.
 */
import { and, asc, eq, gt, isNotNull, isNull, sql } from 'drizzle-orm'
import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { ActingPerson, DevicePerson, DeviceView, Viewer } from '../../shared/api.ts'
import {
  DEVICE_PIN_MAX_FAILURES,
  DEVICE_PIN_WINDOW_MINUTES,
  PIN_IDLE_SECONDS,
  PIN_LOCK_MINUTES,
  PIN_MAX_FAILURES,
  TURN_MAX_MINUTES,
  type Role,
} from '../../shared/domain.ts'
import type { DeviceInput } from '../../shared/schemas.ts'
import { addDays, todayIn } from '../../shared/time.ts'
import { audit, auditIfChanged, auditWhen } from '../audit.ts'
import type { Database } from '../db/client.ts'
import { device, location, person, scheduleWeek, shift } from '../db/schema.ts'
import { done, refused, type Outcome } from '../tasks/outcome.ts'
import { hmacSha256, randomToken } from './encoding.ts'
import { lockEnds, notLocked, pinKey, pinMatches } from './pin.ts'

const DAY_MS = 86_400_000
/** A device used at least every month stays enrolled; one left unused for 30 days is signed out. */
const DEVICE_DAYS = 30
const RENEW_BELOW_DAYS = 15

/** Any route's context, whatever its guard granted. Only the request, the cookies and the bindings are read. */
type WithEnv = { Bindings: Env }

/** What the guard knows about the device asking. */
export interface DeviceSession {
  id: string
  name: string
  locationId: string
  locationName: string
  /** Whoever entered their PIN within the last PIN_IDLE_SECONDS and TURN_MAX_MINUTES, and is still active. */
  acting: Viewer | null
  actingUntil: string | null
  turnEnds: string | null
}

/**
 * The role a device has, whoever has entered a PIN on it. The guard checks
 * routes against it, and `actingPerson` hands it to every rule about a record.
 */
export const DEVICE_ROLE: Role = 'staff'

function isHttps<E extends WithEnv>(c: Context<E>): boolean {
  return new URL(c.req.url).protocol === 'https:'
}

function cookieName<E extends WithEnv>(c: Context<E>): string {
  return isHttps(c) ? '__Host-backroom_device' : 'backroom_device'
}

function writeCookie<E extends WithEnv>(c: Context<E>, token: string) {
  setCookie(c, cookieName(c), token, {
    path: '/',
    httpOnly: true,
    secure: isHttps(c),
    // Strict: the device never follows a link from another site into the app with its cookie.
    sameSite: 'Strict',
    maxAge: DEVICE_DAYS * 86_400,
  })
}

export function deviceToken<E extends WithEnv>(c: Context<E>): string | undefined {
  return getCookie(c, cookieName(c))
}

export function forgetDevice<E extends WithEnv>(c: Context<E>) {
  deleteCookie(c, cookieName(c), { path: '/', secure: isHttps(c) })
}

/** The keyed hash stored for a token. The prefix keeps it apart from session ids made with the same key. */
export function tokenHash(env: Env, token: string): Promise<string> {
  return hmacSha256(env.SESSION_KEY, `device:${token}`)
}

function expiry(now: Date): string {
  return new Date(now.getTime() + DEVICE_DAYS * DAY_MS).toISOString()
}

/** When a PIN entry runs out if nothing more is done: PIN_IDLE_SECONDS from now, or the end of the turn if that is sooner. */
function actingEnds(now: Date, turnEnds: string): string {
  const idle = new Date(now.getTime() + PIN_IDLE_SECONDS * 1000).toISOString()
  return idle < turnEnds ? idle : turnEnds
}

/**
 * The device a token names, if it is enrolled, unexpired and at a location
 * still open, as one statement for a batch. A batch keys columns by name, so
 * each column gets a name of its own.
 */
export function deviceStatement(db: Database, hash: string, now: Date) {
  const at = now.toISOString()
  return db
    .select({
      id: sql<string>`${device.id}`.as('device_id'),
      name: sql<string>`${device.name}`.as('device_name'),
      locationId: device.locationId,
      locationName: sql<string>`${location.name}`.as('location_name'),
      expiresAt: device.expiresAt,
      actingUntil: device.actingUntil,
      turnEnds: device.actingTurnEnds,
      actingId: sql<string | null>`${person.id}`.as('acting_id'),
      actingEmail: person.email,
      actingName: person.displayName,
      actingRole: person.role,
    })
    .from(device)
    .innerJoin(location, and(eq(location.id, device.locationId), isNull(location.archivedAt)))
    .leftJoin(
      person,
      and(eq(person.id, device.actingPersonId), eq(person.state, 'active'), gt(device.actingUntil, at), gt(device.actingTurnEnds, at)),
    )
    .where(and(eq(device.tokenHash, hash), isNull(device.revokedAt), gt(device.expiresAt, at)))
}

type DeviceRow = Awaited<ReturnType<typeof deviceStatement>>[number]

/** Turns the row into the session, and gives a device in the second half of its time a fresh 30 days. */
export async function deviceSession<E extends WithEnv>(c: Context<E>, db: Database, row: DeviceRow, token: string, now: Date): Promise<DeviceSession> {
  if (new Date(row.expiresAt).getTime() - now.getTime() < RENEW_BELOW_DAYS * DAY_MS) {
    await db.update(device).set({ expiresAt: expiry(now) }).where(eq(device.id, row.id))
    writeCookie(c, token)
  }
  const acting =
    row.actingId && row.actingEmail && row.actingName && row.actingRole
      ? { personId: row.actingId, email: row.actingEmail, displayName: row.actingName, role: row.actingRole }
      : null
  return {
    id: row.id,
    name: row.name,
    locationId: row.locationId,
    locationName: row.locationName,
    acting,
    actingUntil: acting ? row.actingUntil : null,
    turnEnds: acting ? row.turnEnds : null,
  }
}

export function actingPersonOf(session: DeviceSession): ActingPerson | null {
  if (!session.acting || !session.actingUntil || !session.turnEnds) return null
  return { personId: session.acting.personId, displayName: session.acting.displayName, until: session.actingUntil, turnEnds: session.turnEnds }
}

/**
 * Makes this browser a shared device for one location. The manager's own
 * session on this browser ends in the same step, so the tablet does not
 * keep their rights.
 */
export async function enrolDevice<E extends WithEnv>(c: Context<E>, db: Database, manager: Viewer, input: DeviceInput, endPersonalSession: () => Promise<void>): Promise<Outcome<DeviceView>> {
  const place = await db
    .select({ id: location.id, name: location.name })
    .from(location)
    .where(and(eq(location.id, input.locationId), isNull(location.archivedAt)))
    .get()
  if (!place) return refused(404, 'not_found', 'That location no longer exists.', 'locationId')

  const id = crypto.randomUUID()
  const token = randomToken()
  const now = new Date()
  await db.batch([
    db.insert(device).values({
      id,
      name: input.name,
      locationId: place.id,
      tokenHash: await tokenHash(c.env, token),
      enrolledBy: manager.personId,
      expiresAt: expiry(now),
    }),
    audit(db, manager, { action: 'device.enrolled', entity: 'device', entityId: id, detail: { name: input.name, location: place.name } }),
  ])
  await endPersonalSession()
  writeCookie(c, token)
  return done({
    id,
    name: input.name,
    locationId: place.id,
    locationName: place.name,
    enrolledBy: manager.displayName,
    createdAt: now.toISOString(),
  })
}

export async function listDevices(db: Database): Promise<DeviceView[]> {
  const rows = await db
    .select({
      id: device.id,
      name: device.name,
      locationId: device.locationId,
      locationName: location.name,
      enrolledBy: person.displayName,
      createdAt: device.createdAt,
    })
    .from(device)
    .innerJoin(location, eq(location.id, device.locationId))
    .leftJoin(person, eq(person.id, device.enrolledBy))
    .where(and(isNull(device.revokedAt), gt(device.expiresAt, new Date().toISOString())))
    .orderBy(asc(location.name), asc(device.name))
  return rows.map((row) => ({ ...row, enrolledBy: row.enrolledBy ?? null }))
}

/** Signs a device out for good. Its next request answers 401. */
export async function revokeDevice(db: Database, manager: Viewer, id: string): Promise<Outcome<null>> {
  const found = await db.select({ name: device.name }).from(device).where(and(eq(device.id, id), isNull(device.revokedAt))).get()
  if (!found) return refused(404, 'not_found', 'That device is no longer enrolled.')
  await db.batch([
    db
      .update(device)
      .set({ revokedAt: new Date().toISOString(), tokenHash: null, actingPersonId: null, actingUntil: null, actingTurnEnds: null })
      .where(and(eq(device.id, id), isNull(device.revokedAt))),
    auditIfChanged(db, manager, { action: 'device.revoked', entity: 'device', entityId: id, detail: { name: found.name } }),
  ])
  return done(null)
}

/**
 * Who may enter a PIN on a device: active people with a PIN who have a
 * published shift at its location today or yesterday (a closing shift runs
 * past midnight), whatever their role. Nobody else's name reaches the
 * device, and nobody else's PIN is taken there.
 */
function mayUseDevice(session: Pick<DeviceSession, 'locationId'>, timeZone: string, now: Date) {
  const today = todayIn(timeZone, now)
  return and(eq(person.state, 'active'), isNotNull(person.pinHash), publishedShiftAt(session.locationId, [addDays(today, -1), today]))
}

/** True for a person with a published shift at the location on one of the dates. */
function publishedShiftAt(locationId: string, dates: string[]) {
  return sql`EXISTS (SELECT 1 FROM ${shift} INNER JOIN ${scheduleWeek} ON ${scheduleWeek.id} = ${shift.weekId}
    WHERE ${shift.personId} = ${person.id} AND ${scheduleWeek.locationId} = ${locationId}
      AND ${scheduleWeek.state} = 'published' AND ${shift.date} IN (${sql.join(
        dates.map((date) => sql`${date}`),
        sql`, `,
      )}))`
}

export async function devicePeople(db: Database, session: DeviceSession, timeZone: string, now = new Date()): Promise<DevicePerson[]> {
  return db
    .select({ personId: person.id, displayName: person.displayName })
    .from(person)
    .where(mayUseDevice(session, timeZone, now))
    .orderBy(asc(person.displayName))
}

const WRONG_PIN = (left: number) =>
  refused(
    403,
    'pin_wrong',
    left > 0
      ? `That PIN is not right. ${left} ${left === 1 ? 'try' : 'tries'} left before a ${PIN_LOCK_MINUTES} minute wait.`
      : 'That PIN is not right.',
    'pin',
  )

const PERSON_LOCKED = refused(429, 'pin_locked', `Too many wrong PINs for this name. Try again in ${PIN_LOCK_MINUTES} minutes, or ask a manager.`, 'pin')
const DEVICE_LOCKED = refused(429, 'device_locked', `Too many wrong PINs on this device. Try again in ${PIN_LOCK_MINUTES} minutes.`, 'pin')

/**
 * Checks a PIN on a device and, when it is right, records the person as
 * acting there for PIN_IDLE_SECONDS, in a turn of TURN_MAX_MINUTES at most.
 *
 * Two counters hold back guessing. The person's counts wrong PINs since their
 * last right one, and only their own right PIN or the end of a lockout clears
 * it. The device's counts wrong PINs for anyone within
 * DEVICE_PIN_WINDOW_MINUTES of the first, and only time clears it, so someone
 * entering their own PIN between guesses at a coworker's gains nothing.
 *
 * The PIN is compared first, but nothing is said about it until one batch has
 * counted the try against both counters, armed any lockout it reaches,
 * written the records, and recorded the person as acting. A try the batch
 * finds locked out counts as wrong whatever the comparison said, so tries
 * sent at once cannot get past a limit.
 */
export async function unlockDevice(
  db: Database,
  env: Env,
  session: DeviceSession,
  input: { personId: string; pin: string },
  timeZone: string,
  now = new Date(),
): Promise<Outcome<ActingPerson>> {
  const at = now.toISOString()
  const eligible = and(eq(person.id, input.personId), mayUseDevice(session, timeZone, now))
  const stored = await db.select({ hash: person.pinHash, salt: person.pinSalt }).from(person).where(eligible).get()
  const right = stored?.hash && stored.salt ? await pinMatches(await pinKey(env), { hash: stored.hash, salt: stored.salt }, input.pin) : false
  // The hash that was compared, or nothing for a wrong PIN; a PIN changed since then counts as wrong.
  const proof = right && stored?.hash ? stored.hash : ''

  const lockEnd = lockEnds(now)
  const turnEnds = new Date(now.getTime() + TURN_MAX_MINUTES * 60_000).toISOString()
  const until = actingEnds(now, turnEnds)
  const windowEnd = new Date(now.getTime() + DEVICE_PIN_WINDOW_MINUTES * 60_000).toISOString()
  const success = sql`EXISTS (SELECT 1 FROM ${person} WHERE ${and(eligible, notLocked(person, at), eq(person.pinHash, proof))})`
  const windowOpen = sql`(${device.pinWindowEnds} IS NOT NULL AND ${device.pinWindowEnds} > ${at})`
  const deviceBefore = sql`(CASE WHEN ${windowOpen} THEN ${device.pinFailures} ELSE 0 END)`
  const personBefore = sql`(CASE WHEN ${person.pinLockedUntil} <= ${at} THEN 0 ELSE ${person.pinFailures} END)`
  const personRight = sql`${person.pinHash} = ${proof}`
  const deviceActor = { personId: null, device: { id: session.id } }

  const [deviceTry, , personTry, , , standing] = await db.batch([
    db
      .update(device)
      .set({
        pinFailures: sql`CASE WHEN ${success} THEN ${deviceBefore} ELSE ${deviceBefore} + 1 END`,
        pinWindowEnds: sql`CASE WHEN ${windowOpen} THEN ${device.pinWindowEnds} ELSE ${windowEnd} END`,
        pinLockedUntil: sql`CASE WHEN NOT ${success} AND ${deviceBefore} + 1 >= ${DEVICE_PIN_MAX_FAILURES} THEN ${lockEnd} ELSE NULL END`,
        actingPersonId: sql`CASE WHEN ${success} THEN ${input.personId} ELSE ${device.actingPersonId} END`,
        actingUntil: sql`CASE WHEN ${success} THEN ${until} ELSE ${device.actingUntil} END`,
        actingTurnEnds: sql`CASE WHEN ${success} THEN ${turnEnds} ELSE ${device.actingTurnEnds} END`,
      })
      .where(and(eq(device.id, session.id), notLocked(device, at)))
      .returning({ lockedUntil: device.pinLockedUntil, actingPersonId: device.actingPersonId, actingUntil: device.actingUntil }),
    auditWhen(db, deviceActor, { action: 'device.pin_locked', entity: 'device', entityId: session.id }, lockArmed(device, session.id, lockEnd)),
    db
      .update(person)
      .set({
        pinFailures: sql`CASE WHEN ${personRight} THEN 0 ELSE ${personBefore} + 1 END`,
        pinLockedUntil: sql`CASE WHEN NOT ${personRight} AND ${personBefore} + 1 >= ${PIN_MAX_FAILURES} THEN ${lockEnd} ELSE NULL END`,
      })
      .where(and(eligible, notLocked(person, at), deviceTookTry(session.id, lockEnd)))
      .returning({ failures: person.pinFailures, lockedUntil: person.pinLockedUntil, displayName: person.displayName }),
    auditWhen(db, deviceActor, { action: 'person.pin_locked', entity: 'person', entityId: input.personId }, lockArmed(person, input.personId, lockEnd)),
    auditWhen(
      db,
      { personId: input.personId, device: { id: session.id } },
      { action: 'device.unlocked', entity: 'device', entityId: session.id },
      sql`EXISTS (SELECT 1 FROM ${device} WHERE ${device.id} = ${session.id} AND ${device.actingPersonId} = ${input.personId} AND ${device.actingUntil} = ${until})`,
    ),
    db.select({ lockedUntil: person.pinLockedUntil }).from(person).where(eligible),
  ])

  const counted = deviceTry[0]
  if (!counted) return DEVICE_LOCKED
  const tried = personTry[0]
  if (tried && counted.actingPersonId === input.personId && counted.actingUntil === until) {
    return done({ personId: input.personId, displayName: tried.displayName, until, turnEnds })
  }
  if (tried?.lockedUntil === lockEnd) return PERSON_LOCKED
  if (counted.lockedUntil === lockEnd) return DEVICE_LOCKED
  if (tried) return WRONG_PIN(PIN_MAX_FAILURES - tried.failures)
  const lockedUntil = standing[0]?.lockedUntil
  return lockedUntil && lockedUntil > at ? PERSON_LOCKED : WRONG_PIN(0)
}

/** True when the lockout `lockEnd`, armed by this try, is on the row. */
function lockArmed(table: typeof device | typeof person, id: string, lockEnd: string) {
  return sql`EXISTS (SELECT 1 FROM ${table} WHERE ${table.id} = ${id} AND ${table.pinLockedUntil} = ${lockEnd})`
}

/** True when the device counted this try: it was not locked out before it, so it is unlocked now or locked by this try. */
function deviceTookTry(id: string, lockEnd: string) {
  return sql`EXISTS (SELECT 1 FROM ${device} WHERE ${device.id} = ${id} AND (${device.pinLockedUntil} IS NULL OR ${device.pinLockedUntil} = ${lockEnd}))`
}

/** Ends the PIN entry at once, such as when the person taps Done. */
export async function lockDevice(db: Database, session: Pick<DeviceSession, 'id'>): Promise<void> {
  await db.update(device).set({ actingPersonId: null, actingUntil: null, actingTurnEnds: null }).where(eq(device.id, session.id))
}

/** Gives the acting person another PIN_IDLE_SECONDS, for an action they are taking now, up to the end of their turn. */
export async function keepActing(db: Database, session: DeviceSession, now = new Date()): Promise<string | null> {
  if (!session.acting || !session.turnEnds) return null
  const until = actingEnds(now, session.turnEnds)
  await db
    .update(device)
    .set({ actingUntil: until })
    .where(and(eq(device.id, session.id), eq(device.actingPersonId, session.acting.personId), eq(device.actingTurnEnds, session.turnEnds)))
  return until
}
