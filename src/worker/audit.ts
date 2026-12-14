import { sql } from 'drizzle-orm'
import type { Viewer } from '../shared/api.ts'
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
export function audit(db: Database, actor: Pick<Viewer, 'personId'> | null, entry: AuditEntry) {
  return db.insert(auditEvent).values({
    actorPersonId: actor?.personId ?? null,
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
export function auditIfChanged(db: Database, actor: Pick<Viewer, 'personId'> | null, entry: AuditEntry) {
  // The columns of audit_event in table order. A null id takes the next number.
  return db.insert(auditEvent).select(sql`
    SELECT NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ${actor?.personId ?? null}, ${entry.action}, ${entry.entity},
      ${entry.entityId ?? null}, ${entry.detail ? JSON.stringify(entry.detail) : null}
    WHERE changes() > 0`)
}
