import { sql, type SQL } from 'drizzle-orm'
import type { Actor } from './auth/acting.ts'
import type { Database } from './db/client.ts'
import { auditEvent } from './db/schema.ts'

export interface AuditEntry {
  /** What happened, as `entity.verb`: `person.invited`, `shift.moved`. */
  action: `${string}.${string}`
  /** The table the change landed in. */
  entity: string
  entityId?: string | null
  /** The values worth keeping, such as the role before and after. Never a secret. */
  detail?: Record<string, unknown>
}

/**
 * Builds the `audit_event` insert for a change. Put it in the same
 * `db.batch([...])` as the change itself, so the record exists exactly when
 * the change does.
 */
/** Who did it, and the shared device it was done on. A device alone, with no person, is something tried there by nobody known. */
type AuditActor = { personId: Actor['personId'] | null; device?: Pick<NonNullable<Actor['device']>, 'id'> } | null

export function audit(db: Database, actor: AuditActor, entry: AuditEntry) {
  return db.insert(auditEvent).values({
    actorPersonId: actor?.personId ?? null,
    deviceId: actor?.device?.id ?? null,
    action: entry.action,
    entity: entry.entity,
    entityId: entry.entityId ?? null,
    detail: entry.detail ?? null,
  })
}

/**
 * The same record, written only when the statement just before it in the
 * batch changed a row. Put it straight after an UPDATE or DELETE that names
 * the version it expects, so a refused stale save leaves no trace of a change
 * that never happened.
 */
export function auditIfChanged(db: Database, actor: AuditActor, entry: AuditEntry) {
  return auditWhen(db, actor, entry, sql`changes() > 0`)
}

/** The same record, written only when `condition` holds as the batch reaches it. */
export function auditWhen(db: Database, actor: AuditActor, entry: AuditEntry, condition: SQL) {
  // The columns of audit_event in table order. A null id takes the next number.
  return db.insert(auditEvent).select(sql`
    SELECT NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ${actor?.personId ?? null}, ${entry.action}, ${entry.entity},
      ${entry.entityId ?? null}, ${entry.detail ? JSON.stringify(entry.detail) : null}, ${actor?.device?.id ?? null}
    WHERE ${condition}`)
}
