/**
 * PINs for shared devices: setting one, and the pieces of checking one with a lockout.
 *
 * A PIN is four to eight digits, so it has at most a hundred million values
 * and usually ten thousand. No hash makes that hard to search once someone
 * holds both the table and the key, and a slow one would not fit the free
 * plan's few milliseconds of CPU per request. So the hash is one HMAC-SHA256
 * keyed with the SESSION_KEY secret over a salt of the person's own and the
 * PIN. A copy of the database alone cannot be searched for PINs, because the
 * key is not in it, and equal PINs never hash alike. Guessing on a device is
 * held back by the lockouts in `device.ts`, not by the hash.
 *
 * A device asks for a name and then a PIN, so two people may hold the same
 * PIN, and setting one never compares it with anyone else's.
 */
import { and, eq, sql } from 'drizzle-orm'
import { PIN_LOCK_MINUTES, PIN_SETS_PER_HOUR } from '../../shared/domain.ts'
import { audit, auditIfChanged } from '../audit.ts'
import type { Database } from '../db/client.ts'
import { auditEvent, device, person } from '../db/schema.ts'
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

/** A new PIN, or none, ends the turn the old one started, in case someone else learned it. */
const endTurn = { actingPersonId: null, actingUntil: null, actingTurnEnds: null }

const TOO_MANY_SETS = refused(429, 'pin_changes', `You have changed your PIN ${PIN_SETS_PER_HOUR} times in the last hour. Try again later.`, 'pin')

/**
 * Sets a person's PIN, at most PIN_SETS_PER_HOUR times in any hour. The
 * count is of this person's own `person.pin_set` records, read inside the
 * statement that sets the PIN, so sets sent at once cannot pass it.
 */
export async function setPin(db: Database, env: Env, personId: string, pin: string, now = new Date()): Promise<Outcome<null>> {
  const salt = newSalt()
  const hash = await hashPin(await pinKey(env), salt, pin)
  const since = new Date(now.getTime() - 3_600_000).toISOString()
  const setsThisHour = sql`(SELECT count(*) FROM ${auditEvent} WHERE ${auditEvent.entity} = 'person' AND ${auditEvent.entityId} = ${personId}
    AND ${auditEvent.action} = 'person.pin_set' AND ${auditEvent.at} > ${since})`
  const [updated] = await db.batch([
    db
      .update(person)
      .set({ pinHash: hash, pinSalt: salt, pinFailures: 0, pinLockedUntil: null })
      .where(and(eq(person.id, personId), sql`${setsThisHour} < ${PIN_SETS_PER_HOUR}`))
      .returning({ id: person.id }),
    auditIfChanged(db, { personId }, { action: 'person.pin_set', entity: 'person', entityId: personId }),
    db.update(device).set(endTurn).where(and(eq(device.actingPersonId, personId), sql`changes() > 0`)),
  ])
  return updated.length > 0 ? done(null) : TOO_MANY_SETS
}

export async function clearPin(db: Database, personId: string): Promise<void> {
  await db.batch([
    db.update(person).set({ pinHash: null, pinSalt: null, pinFailures: 0, pinLockedUntil: null }).where(eq(person.id, personId)),
    audit(db, { personId }, { action: 'person.pin_cleared', entity: 'person', entityId: personId }),
    db.update(device).set(endTurn).where(eq(device.actingPersonId, personId)),
  ])
}

export async function hasPin(db: Database, personId: string): Promise<boolean> {
  const row = await db.select({ hash: person.pinHash }).from(person).where(eq(person.id, personId)).get()
  return Boolean(row?.hash)
}

export function lockEnds(now: Date): string {
  return new Date(now.getTime() + PIN_LOCK_MINUTES * 60_000).toISOString()
}

/** True while the counter's lockout has not ended. */
export function notLocked(table: { pinLockedUntil: unknown }, now: string) {
  return sql`(${table.pinLockedUntil} IS NULL OR ${table.pinLockedUntil} <= ${now})`
}
