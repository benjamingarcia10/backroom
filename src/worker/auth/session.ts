import { and, eq, gt, lt } from 'drizzle-orm'
import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { Viewer } from '../../shared/api.ts'
import type { BusinessRow } from '../app.ts'
import { database, type Database } from '../db/client.ts'
import { business, person, session } from '../db/schema.ts'
import { deviceSession, deviceStatement, deviceToken, forgetDevice, tokenHash, type DeviceSession } from './device.ts'
import { hmacSha256, randomToken } from './encoding.ts'

const DAY_MS = 86_400_000
export const SESSION_DAYS = 30
/** A session used in its second half gets a fresh 30 days, so people who open the app stay signed in. */
const RENEW_BELOW_DAYS = 15

/** Any route's context, whatever its guard granted. Only the request, the cookies and the bindings are read. */
type WithEnv = { Bindings: Env }

function isHttps<E extends WithEnv>(c: Context<E>): boolean {
  return new URL(c.req.url).protocol === 'https:'
}

function cookieName<E extends WithEnv>(c: Context<E>): string {
  // The __Host- prefix makes a browser refuse the cookie unless it is Secure and bound to this host alone.
  return isHttps(c) ? '__Host-backroom_session' : 'backroom_session'
}

/**
 * The cookie holds a random token. The table holds only a keyed hash of it,
 * so a copy of the database cannot be replayed as anyone's session.
 */
function sessionId(env: Env, token: string): Promise<string> {
  return hmacSha256(env.SESSION_KEY, token)
}

function writeCookie<E extends WithEnv>(c: Context<E>, token: string) {
  setCookie(c, cookieName(c), token, {
    path: '/',
    httpOnly: true,
    secure: isHttps(c),
    sameSite: 'Lax',
    maxAge: SESSION_DAYS * 86_400,
  })
}

function expiry(now: Date): string {
  return new Date(now.getTime() + SESSION_DAYS * DAY_MS).toISOString()
}

export async function createSession<E extends WithEnv>(c: Context<E>, personId: string): Promise<void> {
  const token = randomToken()
  await database(c.env)
    .insert(session)
    .values({ id: await sessionId(c.env, token), personId, expiresAt: expiry(new Date()) })
  writeCookie(c, token)
}

/** Who is asking: a person on their own session, or a shared store device. */
export type Principal = { kind: 'person'; viewer: Viewer } | { kind: 'device'; device: DeviceSession }

export interface SessionState {
  principal: Principal | null
  business: BusinessRow | null
}

/**
 * Who is asking, and the business they belong to, in one database round trip.
 * A browser is a shared device or someone's own, never both: a personal
 * session found beside a device cookie, live or dead, is ended. A device
 * cookie that no longer names a live device is cleared too, so a revoked or
 * expired tablet lands signed out rather than on whoever once signed in on
 * it. A device stops working while its module is off.
 */
export async function readSession<E extends WithEnv>(c: Context<E>): Promise<SessionState> {
  const db = database(c.env)
  const now = new Date()
  const device = deviceToken(c)
  if (device) {
    const [devices, businesses] = await db.batch([deviceStatement(db, await tokenHash(c.env, device), now), db.select().from(business)])
    // The device cookie is SameSite=Strict and the sign-in callback arrives from Google, so a session can still be made beside it.
    if (getCookie(c, cookieName(c))) await endSession(c)
    const shop = businesses[0] ?? null
    const found = devices[0]
    if (!found) forgetDevice(c)
    if (!found || !shop?.modules.includes('shared_devices')) return { principal: null, business: shop }
    return { principal: { kind: 'device', device: await deviceSession(c, db, found, device, now) }, business: shop }
  }

  const token = getCookie(c, cookieName(c))
  if (!token) return { principal: null, business: (await db.select().from(business).get()) ?? null }

  const id = await sessionId(c.env, token)
  const [sessions, businesses] = await db.batch([
    db
      .select({
        personId: person.id,
        email: person.email,
        displayName: person.displayName,
        role: person.role,
        expiresAt: session.expiresAt,
      })
      .from(session)
      .innerJoin(person, eq(person.id, session.personId))
      .where(and(eq(session.id, id), eq(person.state, 'active'), gt(session.expiresAt, now.toISOString()))),
    db.select().from(business),
  ])
  const found = sessions[0]
  if (!found) return { principal: null, business: businesses[0] ?? null }

  const { expiresAt, ...viewer } = found
  if (new Date(expiresAt).getTime() - now.getTime() < RENEW_BELOW_DAYS * DAY_MS) {
    await db.update(session).set({ expiresAt: expiry(now) }).where(eq(session.id, id))
    writeCookie(c, token)
  }
  return { principal: { kind: 'person', viewer }, business: businesses[0] ?? null }
}

export async function endSession<E extends WithEnv>(c: Context<E>): Promise<void> {
  const token = getCookie(c, cookieName(c))
  if (token) {
    await database(c.env)
      .delete(session)
      .where(eq(session.id, await sessionId(c.env, token)))
  }
  deleteCookie(c, cookieName(c), { path: '/', secure: isHttps(c) })
}

/** Signs a person out everywhere. Put it in the batch that removes them. */
export function endSessionsOf(db: Database, personId: string) {
  return db.delete(session).where(eq(session.personId, personId))
}

export async function deleteExpiredSessions(env: Env, now: Date): Promise<void> {
  await database(env).delete(session).where(lt(session.expiresAt, now.toISOString()))
}
