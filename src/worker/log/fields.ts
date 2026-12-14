import { and, asc, eq, isNull, max, ne, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { LogFieldView, Viewer } from '../../shared/api.ts'
import { LOG_KINDS, MAX_LOG_FIELDS, type LogFieldKind } from '../../shared/log.ts'
import type { LogFieldInput, LogFieldUpdateInput } from '../../shared/schemas.ts'
import { audit, auditIfChanged } from '../audit.ts'
import type { Database } from '../db/client.ts'
import { logField } from '../db/schema.ts'
import { done, refused, type Outcome } from '../tasks/outcome.ts'

type Statement = BatchItem<'sqlite'>
type FieldRow = typeof logField.$inferSelect

/**
 * Every write to `log_field` goes through this file. A field is archived and
 * never deleted, and its kind is fixed when it is added, so the entries
 * recorded under it always keep a field that can read them.
 */
export function fieldView(row: FieldRow): LogFieldView {
  return { id: row.id, label: row.label, kind: row.kind, required: row.required, min: row.min, max: row.max, archived: row.archivedAt !== null }
}

/** Active fields in their order, then archived ones. */
export function fieldsQuery(db: Database, activeOnly = false) {
  return db
    .select()
    .from(logField)
    .where(activeOnly ? isNull(logField.archivedAt) : undefined)
    .orderBy(sql`${logField.archivedAt} IS NOT NULL`, asc(logField.position), asc(logField.createdAt))
}

export async function loadFields(db: Database): Promise<LogFieldView[]> {
  return (await fieldsQuery(db).all()).map(fieldView)
}

const DUPLICATE = refused(409, 'duplicate', 'Another field already has this name. Choose a different one.', 'label')
const NOT_FOUND = refused(404, 'not_found', 'That field no longer exists. Reload to see the latest.')

/** A range belongs only to a kind that takes one. */
const rangeFor = (kind: LogFieldKind, input: { min: number | null; max: number | null }) =>
  LOG_KINDS[kind].ranged ? { min: input.min, max: input.max } : { min: null, max: null }

const sameActiveName = (db: Database, label: string, exceptId: string) =>
  db
    .select({ id: logField.id })
    .from(logField)
    .where(and(sql`lower(${logField.label}) = lower(${label})`, isNull(logField.archivedAt), ne(logField.id, exceptId)))
    .limit(1)

export async function addField(db: Database, actor: Viewer, input: LogFieldInput): Promise<Outcome<LogFieldView>> {
  const [taken, [counts]] = await db.batch([
    sameActiveName(db, input.label, ''),
    db
      .select({ active: sql<number>`count(${logField.id}) FILTER (WHERE ${logField.archivedAt} IS NULL)`, last: max(logField.position) })
      .from(logField),
  ])
  if (taken.length > 0) return DUPLICATE
  if ((counts?.active ?? 0) >= MAX_LOG_FIELDS) {
    return refused(409, 'too_many', `Keep the log under ${MAX_LOG_FIELDS} fields. Archive one you no longer use first.`)
  }
  const id = crypto.randomUUID()
  const row = { id, label: input.label, kind: input.kind, required: input.required, ...rangeFor(input.kind, input), position: (counts?.last ?? -1) + 1 }
  await db.batch([
    db.insert(logField).values(row),
    audit(db, actor, { action: 'log_field.added', entity: 'log_field', entityId: id, detail: { label: row.label, kind: row.kind } }),
  ])
  return done(fieldView({ ...row, archivedAt: null, createdAt: '', updatedAt: '' }))
}

/** Changes a field's name, whether it is required and its range. Entries already recorded keep their values. */
export async function updateField(db: Database, actor: Viewer, id: string, input: LogFieldUpdateInput): Promise<Outcome<LogFieldView>> {
  const [[found], taken] = await db.batch([db.select().from(logField).where(eq(logField.id, id)), sameActiveName(db, input.label, id)])
  if (!found) return NOT_FOUND
  if (found.archivedAt === null && taken.length > 0) return DUPLICATE
  const change = { label: input.label, required: input.required, ...rangeFor(found.kind, input) }
  const [, , [saved]] = await db.batch([
    db
      .update(logField)
      .set({ ...change, updatedAt: new Date().toISOString() })
      .where(eq(logField.id, id)),
    audit(db, actor, { action: 'log_field.updated', entity: 'log_field', entityId: id, detail: { before: { label: found.label }, after: change } }),
    db.select().from(logField).where(eq(logField.id, id)),
  ])
  return saved ? done(fieldView(saved)) : NOT_FOUND
}

/** Archives or restores a field. Sending the state it is already in changes nothing. */
export async function setArchived(db: Database, actor: Viewer, id: string, archived: boolean): Promise<Outcome<LogFieldView>> {
  const [found] = await db.select().from(logField).where(eq(logField.id, id))
  if (!found) return NOT_FOUND
  if (!archived && found.archivedAt !== null) {
    const taken = await sameActiveName(db, found.label, id)
    if (taken.length > 0) return DUPLICATE
  }
  const [, , [saved]] = await db.batch([
    db
      .update(logField)
      .set({ archivedAt: archived ? new Date().toISOString() : null, updatedAt: new Date().toISOString() })
      .where(and(eq(logField.id, id), archived ? isNull(logField.archivedAt) : sql`${logField.archivedAt} IS NOT NULL`)),
    auditIfChanged(db, actor, { action: archived ? 'log_field.archived' : 'log_field.restored', entity: 'log_field', entityId: id, detail: { label: found.label } }),
    db.select().from(logField).where(eq(logField.id, id)),
  ])
  return saved ? done(fieldView(saved)) : NOT_FOUND
}

/** Numbers the named fields in the order given. The page sends every active field. */
export async function reorderFields(db: Database, actor: Viewer, ids: string[]): Promise<LogFieldView[]> {
  const updates: Statement[] = [...new Set(ids)].map((id, position) => db.update(logField).set({ position }).where(eq(logField.id, id)))
  await db.batch([audit(db, actor, { action: 'log_field.reordered', entity: 'log_field', detail: { ids } }), ...updates])
  return loadFields(db)
}
