/**
 * Checklist templates, the day's runs made from them, and ticking.
 *
 * A run copies its template's name and items when it is created, so editing
 * or removing a template never changes a day that already has its run. Every
 * write to the four checklist tables goes through this file.
 */
import { and, asc, count, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { ChecklistRunItemView, ChecklistTemplateView, Viewer } from '../../shared/api.ts'
import type { ChecklistTemplateInput } from '../../shared/schemas.ts'
import { weekdayMask, weekdaysOf } from '../../shared/tasks.ts'
import { weekdayOf, type IsoDate } from '../../shared/time.ts'
import { audit, auditIfChanged } from '../audit.ts'
import type { Actor } from '../auth/acting.ts'
import type { Database } from '../db/client.ts'
import { checklistItem, checklistRun, checklistRunItem, checklistTemplate, location, person } from '../db/schema.ts'
import { done, mayWork, NOT_ON_SHIFT, refused, type Clock, type Outcome } from './outcome.ts'

type Statement = BatchItem<'sqlite'>

/**
 * The statements that give a date its checklist runs: one per template that
 * falls on the date's weekday, has at least one item, and belongs to an
 * active location. A run's id is the template id and the date, so running
 * them again for the same date creates nothing. The items are copied only
 * into a run that has none yet, which is a run created by the first statement.
 */
export function checklistRunStatements(db: Database, date: IsoDate): Statement[] {
  const weekday = weekdayOf(date)
  // insert().select() lists every column of the table, so each SELECT names them all, in table order.
  return [
    db
      .insert(checklistRun)
      .select(
        sql`SELECT t.id || '_' || ${date}, t.id, t.location_id, ${date}, t.name, t.position, ${new Date().toISOString()}
          FROM checklist_template t JOIN location l ON l.id = t.location_id
          WHERE l.archived_at IS NULL
            AND (t.weekdays >> ${weekday}) & 1 = 1
            AND EXISTS (SELECT 1 FROM checklist_item i WHERE i.template_id = t.id)`,
      )
      .onConflictDoNothing(),
    db.insert(checklistRunItem).select(
      sql`SELECT r.id || ':' || i.id, r.id, i.label, i.position, NULL, NULL
        FROM checklist_run r JOIN checklist_item i ON i.template_id = r.template_id
        WHERE r.date = ${date}
          AND NOT EXISTS (SELECT 1 FROM checklist_run_item x WHERE x.run_id = r.id)`,
    ),
  ]
}

export async function loadTemplates(db: Database): Promise<ChecklistTemplateView[]> {
  const [templates, items] = await db.batch([
    db.select().from(checklistTemplate).orderBy(asc(checklistTemplate.position), asc(checklistTemplate.createdAt)),
    db.select().from(checklistItem).orderBy(asc(checklistItem.position)),
  ])
  return templates.map((row) => ({
    id: row.id,
    locationId: row.locationId,
    name: row.name,
    weekdays: weekdaysOf(row.weekdays),
    items: items.filter((item) => item.templateId === row.id).map((item) => ({ id: item.id, label: item.label })),
  }))
}

function itemStatements(db: Database, templateId: string, items: ChecklistTemplateInput['items']): Statement[] {
  return [
    db.delete(checklistItem).where(eq(checklistItem.templateId, templateId)),
    ...items.map((item, position) => db.insert(checklistItem).values({ id: crypto.randomUUID(), templateId, label: item.label, position })),
  ]
}

const NO_LOCATION = refused(400, 'invalid', 'Choose a location from the list.', 'locationId')
const NO_TEMPLATE = refused(404, 'not_found', 'That checklist no longer exists.')

async function activeLocation(db: Database, id: string): Promise<boolean> {
  const row = await db.select({ archivedAt: location.archivedAt }).from(location).where(eq(location.id, id)).get()
  return Boolean(row && !row.archivedAt)
}

/** Statements that add an empty checklist, for the setup wizard and for Settings. */
export function newTemplateStatements(db: Database, id: string, locationId: string, input: ChecklistTemplateInput, position: number) {
  return [
    db.insert(checklistTemplate).values({ id, locationId, name: input.name, weekdays: weekdayMask(input.weekdays), position }),
    ...itemStatements(db, id, input.items),
  ]
}

export async function addTemplate(db: Database, actor: Viewer, input: ChecklistTemplateInput): Promise<Outcome<{ id: string }>> {
  if (!(await activeLocation(db, input.locationId))) return NO_LOCATION
  const id = crypto.randomUUID()
  const existing = await db.select({ total: count() }).from(checklistTemplate).where(eq(checklistTemplate.locationId, input.locationId)).get()
  await db.batch([
    ...(newTemplateStatements(db, id, input.locationId, input, existing?.total ?? 0) as [Statement, ...Statement[]]),
    audit(db, actor, {
      action: 'checklist_template.added',
      entity: 'checklist_template',
      entityId: id,
      detail: { name: input.name, items: input.items.length },
    }),
  ])
  return done({ id })
}

export async function updateTemplate(db: Database, actor: Viewer, id: string, input: ChecklistTemplateInput): Promise<Outcome<{ id: string }>> {
  if (!(await activeLocation(db, input.locationId))) return NO_LOCATION
  const before = await db.select({ name: checklistTemplate.name }).from(checklistTemplate).where(eq(checklistTemplate.id, id)).get()
  if (!before) return NO_TEMPLATE
  await db.batch([
    db
      .update(checklistTemplate)
      .set({ name: input.name, locationId: input.locationId, weekdays: weekdayMask(input.weekdays), updatedAt: new Date().toISOString() })
      .where(eq(checklistTemplate.id, id)),
    ...itemStatements(db, id, input.items),
    audit(db, actor, {
      action: 'checklist_template.updated',
      entity: 'checklist_template',
      entityId: id,
      detail: { from: before.name, to: input.name, items: input.items.length, weekdays: input.weekdays },
    }),
  ])
  return done({ id })
}

export async function removeTemplate(db: Database, actor: Viewer, id: string): Promise<Outcome<{ id: string }>> {
  const [removed] = await db.batch([
    db.delete(checklistTemplate).where(eq(checklistTemplate.id, id)).returning({ name: checklistTemplate.name }),
    auditIfChanged(db, actor, { action: 'checklist_template.removed', entity: 'checklist_template', entityId: id }),
  ])
  return removed.length > 0 ? done({ id }) : NO_TEMPLATE
}

function readItem(db: Database, id: string) {
  return db
    .select({ item: checklistRunItem, name: person.displayName })
    .from(checklistRunItem)
    .leftJoin(person, eq(person.id, checklistRunItem.doneBy))
    .where(eq(checklistRunItem.id, id))
}

export function runItemView(row: { item: typeof checklistRunItem.$inferSelect; name: string | null }): ChecklistRunItemView {
  const { item } = row
  return {
    id: item.id,
    label: item.label,
    done: item.doneAt ? { personId: item.doneBy, name: row.name, at: item.doneAt } : null,
  }
}

/**
 * Ticks or unticks one item. Sending the state the item is already in
 * changes nothing and records nothing, so a retried request is safe. A tick
 * keeps the first person who ticked; an untick clears whoever it was.
 */
export async function tickItem(db: Database, actor: Actor, clock: Clock, id: string, ticked: boolean): Promise<Outcome<ChecklistRunItemView>> {
  const found = await db
    .select({ doneBy: checklistRunItem.doneBy, doneAt: checklistRunItem.doneAt, label: checklistRunItem.label, locationId: checklistRun.locationId, date: checklistRun.date })
    .from(checklistRunItem)
    .innerJoin(checklistRun, eq(checklistRun.id, checklistRunItem.runId))
    .where(eq(checklistRunItem.id, id))
    .get()
  if (!found) return refused(404, 'not_found', 'That checklist item no longer exists. Reload to see the latest.')
  if (!(await mayWork(db, actor, found, clock))) return NOT_ON_SHIFT

  const entry = { entity: 'checklist_run_item', entityId: id }
  const change: [Statement, Statement] = ticked
    ? [
        db
          .update(checklistRunItem)
          .set({ doneBy: actor.personId, doneAt: new Date().toISOString() })
          .where(and(eq(checklistRunItem.id, id), isNull(checklistRunItem.doneAt))),
        auditIfChanged(db, actor, { action: 'checklist_item.ticked', ...entry, detail: { label: found.label, date: found.date } }),
      ]
    : [
        db
          .update(checklistRunItem)
          .set({ doneBy: null, doneAt: null })
          .where(and(eq(checklistRunItem.id, id), isNotNull(checklistRunItem.doneAt))),
        auditIfChanged(db, actor, {
          action: 'checklist_item.unticked',
          ...entry,
          detail: { label: found.label, date: found.date, tickedBy: found.doneBy, tickedAt: found.doneAt },
        }),
      ]
  const results = await db.batch([...change, readItem(db, id)])
  const row = (results.at(-1) as Array<Parameters<typeof runItemView>[0]>)[0]
  return row ? done(runItemView(row)) : refused(404, 'not_found', 'That checklist item no longer exists.')
}
