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
