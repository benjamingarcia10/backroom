/**
 * PINs for shared devices: setting one, and checking one with a lockout.
 *
 * A PIN is four to eight digits, so it has at most a hundred million values
 * and usually ten thousand. No hash makes that hard to search once someone
 * holds both the table and the key, and a slow one would not fit the free
 * plan's few milliseconds of CPU per request. So the hash is one HMAC-SHA256
 * keyed with the SESSION_KEY secret over a salt of the person's own and the
 * PIN. A copy of the database alone cannot be searched for PINs, because the
 * key is not in it, and equal PINs never hash alike. Guessing on a device is
 * held back by the lockouts below, not by the hash.
 */
import { and, eq, isNotNull, ne, sql } from 'drizzle-orm'
import { PIN_LOCK_MINUTES } from '../../shared/domain.ts'
import { audit } from '../audit.ts'
import type { Database } from '../db/client.ts'
import { person } from '../db/schema.ts'
import { done, refused, type Outcome } from '../tasks/outcome.ts'
import { base64Url } from './encoding.ts'

export type PinKey = CryptoKey

/** Import once per request, then hash as many PINs as the request needs. */
export function pinKey(env: Env): Promise<PinKey> {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
}

export async function hashPin(key: PinKey, salt: string, pin: string): Promise<string> {
  // The prefix keeps a PIN hash from ever equalling a session or device id made with the same key.
  return base64Url(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`pin:${salt}:${pin}`)))
}

function newSalt(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(16)))
}

/** Compares two hashes in time that does not depend on where they differ. */
function sameHash(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let difference = 0
  for (let index = 0; index < a.length; index++) difference |= a.charCodeAt(index) ^ b.charCodeAt(index)
  return difference === 0
}

export async function pinMatches(key: PinKey, stored: { hash: string; salt: string }, pin: string): Promise<boolean> {
  return sameHash(await hashPin(key, stored.salt, pin), stored.hash)
}

/**
 * Sets a person's PIN. A PIN that someone else already uses is refused, so
 * a PIN alone always names one person; the refusal says nothing about who.
 * The check hashes the PIN once for each other person with a PIN, which is
 * why the hash must stay cheap.
 */
export async function setPin(db: Database, env: Env, personId: string, pin: string): Promise<Outcome<null>> {
  const key = await pinKey(env)
  const others = await db
    .select({ hash: person.pinHash, salt: person.pinSalt })
    .from(person)
    .where(and(ne(person.id, personId), ne(person.state, 'removed'), isNotNull(person.pinHash), isNotNull(person.pinSalt)))
  for (const other of others) {
    if (other.hash && other.salt && (await pinMatches(key, { hash: other.hash, salt: other.salt }, pin))) {
      return refused(409, 'pin_taken', 'Someone else already uses that PIN. Choose another.', 'pin')
    }
  }
  const salt = newSalt()
  await db.batch([
    db
      .update(person)
      .set({ pinHash: await hashPin(key, salt, pin), pinSalt: salt, pinFailures: 0, pinLockedUntil: null })
      .where(eq(person.id, personId)),
    audit(db, { personId }, { action: 'person.pin_set', entity: 'person', entityId: personId }),
  ])
  return done(null)
}

export async function clearPin(db: Database, personId: string): Promise<void> {
  await db.batch([
    db.update(person).set({ pinHash: null, pinSalt: null, pinFailures: 0, pinLockedUntil: null }).where(eq(person.id, personId)),
    audit(db, { personId }, { action: 'person.pin_cleared', entity: 'person', entityId: personId }),
  ])
}

export async function hasPin(db: Database, personId: string): Promise<boolean> {
  const row = await db.select({ hash: person.pinHash }).from(person).where(eq(person.id, personId)).get()
  return Boolean(row?.hash)
}

export function lockEnds(now: Date): string {
  return new Date(now.getTime() + PIN_LOCK_MINUTES * 60_000).toISOString()
}

/**
 * The failure count a try starts from: the stored count, or none when the
 * last lockout has ended. Shared by the person and device counters.
 */
export function failuresBefore(table: { pinFailures: unknown; pinLockedUntil: unknown }, now: string) {
  return sql`(CASE WHEN ${table.pinLockedUntil} <= ${now} THEN 0 ELSE ${table.pinFailures} END)`
}

/** True while the counter's lockout has not ended. */
export function notLocked(table: { pinLockedUntil: unknown }, now: string) {
  return sql`(${table.pinLockedUntil} IS NULL OR ${table.pinLockedUntil} <= ${now})`
}

/**
 * Counts a try against a counter before the PIN is checked, and arms the
 * lockout on the try that reaches the limit. A right PIN then clears both.
 * Counting first means that tries sent all at once cannot get past the limit
 * before any of them is recorded.
 */
export function countTry(table: { pinFailures: unknown; pinLockedUntil: unknown }, now: Date, limit: number) {
  const at = now.toISOString()
  const before = failuresBefore(table, at)
  return {
    pinFailures: sql`${before} + 1`,
    pinLockedUntil: sql`CASE WHEN ${before} + 1 >= ${limit} THEN ${lockEnds(now)} ELSE NULL END`,
  }
}
