/**
 * Tasks, and the recurring tasks that make them. Every write to `task` and
 * `recurring_task` goes through this file.
 *
 * A task made by a recurring task has the recurring task's id and the date as
 * its id, so making a day twice makes nothing new. A removed task keeps its
 * row with `removed_at` set, so making the day again does not bring it back.
 */
import { and, asc, eq, isNotNull, isNull, sql, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import type { BatchItem } from 'drizzle-orm/batch'
import type { RecurringTaskView, TaskView, Viewer } from '../../shared/api.ts'
import type { RecurringTaskInput, TaskInput } from '../../shared/schemas.ts'
import { weekdayMask, weekdaysOf } from '../../shared/tasks.ts'
import { weekdayOf, type IsoDate } from '../../shared/time.ts'
import { audit, auditIfChanged } from '../audit.ts'
import type { Actor } from '../auth/acting.ts'
import type { Database } from '../db/client.ts'
import { location, person, recurringTask, scheduleWeek, shift, task } from '../db/schema.ts'
import { done, mayWork, NOT_ON_SHIFT, refused, type Clock, type Outcome } from './outcome.ts'

type Statement = BatchItem<'sqlite'>

/** The statement that gives a date the tasks of every recurring task that falls on its weekday. */
export function recurringTaskStatements(db: Database, date: IsoDate): Statement[] {
  // insert().select() lists every column of the table, so the SELECT names them all, in table order.
  return [
    db
      .insert(task)
      .select(
        sql`SELECT r.id || '_' || ${date}, r.location_id, ${date}, r.title, NULL, r.id, NULL, NULL, r.created_by, ${new Date().toISOString()}, NULL
          FROM recurring_task r JOIN location l ON l.id = r.location_id
          WHERE r.removed_at IS NULL
            AND l.archived_at IS NULL
            AND (r.weekdays >> ${weekdayOf(date)}) & 1 = 1`,
      )
      .onConflictDoNothing(),
  ]
}

const shiftPerson = alias(person, 'shift_person')
const doneByPerson = alias(person, 'done_by_person')

/**
 * Inside a D1 batch, rows come back keyed by column name, so two joined
 * columns with the same name overwrite each other. Every column here has a
 * name of its own.
 */
export function tasksQuery(db: Database, where: SQL | undefined) {
  return db
    .select({
      id: task.id,
      title: task.title,
      locationId: task.locationId,
      date: task.date,
      shiftId: task.shiftId,
      recurringTaskId: task.recurringTaskId,
      doneBy: task.doneBy,
      doneAt: task.doneAt,
      shiftPersonId: sql<string | null>`${shift.personId}`.as('shift_person_id'),
      shiftStarts: sql<number | null>`${shift.starts}`.as('shift_starts'),
      shiftEnds: sql<number | null>`${shift.ends}`.as('shift_ends'),
      shiftPersonName: sql<string | null>`${shiftPerson.displayName}`.as('shift_person_name'),
      doneByName: sql<string | null>`${doneByPerson.displayName}`.as('done_by_name'),
    })
    .from(task)
    .leftJoin(shift, eq(shift.id, task.shiftId))
    .leftJoin(shiftPerson, eq(shiftPerson.id, shift.personId))
    .leftJoin(doneByPerson, eq(doneByPerson.id, task.doneBy))
    .where(and(isNull(task.removedAt), where))
    .orderBy(sql`${shift.starts} IS NOT NULL`, asc(shift.starts), asc(task.createdAt), sql`"task".rowid`)
}

type TaskRow = Awaited<ReturnType<typeof tasksQuery>>[number]

export function taskView(row: TaskRow): TaskView {
  const placed = row.shiftId !== null && row.shiftPersonId !== null && row.shiftStarts !== null && row.shiftEnds !== null
  return {
    id: row.id,
    title: row.title,
    locationId: row.locationId,
    date: row.date,
    shift: placed
      ? { id: row.shiftId ?? '', personId: row.shiftPersonId ?? '', personName: row.shiftPersonName ?? '', starts: row.shiftStarts ?? 0, ends: row.shiftEnds ?? 0 }
      : null,
    recurring: row.recurringTaskId !== null,
    done: row.doneAt ? { personId: row.doneBy, name: row.doneByName, at: row.doneAt } : null,
  }
}

export async function readTasks(db: Database, where: SQL): Promise<TaskView[]> {
  return (await tasksQuery(db, where)).map(taskView)
}

const NO_LOCATION = refused(400, 'invalid', 'Choose a location from the list.', 'locationId')
const GONE = refused(404, 'not_found', 'That task no longer exists. Reload to see the latest.')

async function activeLocation(db: Database, id: string): Promise<boolean> {
  const row = await db.select({ archivedAt: location.archivedAt }).from(location).where(eq(location.id, id)).get()
  return Boolean(row && !row.archivedAt)
}

async function readTask(db: Database, id: string): Promise<TaskView | null> {
  return (await readTasks(db, eq(task.id, id)))[0] ?? null
}

export async function addTask(db: Database, actor: Viewer, input: TaskInput): Promise<Outcome<TaskView>> {
  if (!(await activeLocation(db, input.locationId))) return NO_LOCATION
  if (input.shiftId) {
    const found = await db
      .select({ date: shift.date, locationId: scheduleWeek.locationId })
      .from(shift)
      .innerJoin(scheduleWeek, eq(scheduleWeek.id, shift.weekId))
      .where(eq(shift.id, input.shiftId))
      .get()
    if (!found || found.date !== input.date || found.locationId !== input.locationId) {
      return refused(400, 'invalid', 'Choose a shift on that day at that location.', 'shiftId')
    }
  }
  const id = crypto.randomUUID()
  await db.batch([
    db.insert(task).values({ id, ...input, createdBy: actor.personId }),
    audit(db, actor, { action: 'task.added', entity: 'task', entityId: id, detail: { title: input.title, date: input.date, shiftId: input.shiftId } }),
  ])
  const created = await readTask(db, id)
  return created ? done(created) : GONE
}

export async function removeTask(db: Database, actor: Viewer, id: string): Promise<Outcome<{ id: string }>> {
  const [removed] = await db.batch([
    db
      .update(task)
      .set({ removedAt: new Date().toISOString() })
      .where(and(eq(task.id, id), isNull(task.removedAt)))
      .returning({ title: task.title }),
    auditIfChanged(db, actor, { action: 'task.removed', entity: 'task', entityId: id }),
  ])
  return removed.length > 0 ? done({ id }) : GONE
}

/** Completes or reopens a task. Sending the state it is already in changes and records nothing. */
export async function setTaskDone(db: Database, actor: Actor, clock: Clock, id: string, completed: boolean): Promise<Outcome<TaskView>> {
  const found = await db.select().from(task).where(and(eq(task.id, id), isNull(task.removedAt))).get()
  if (!found) return GONE
  if (!(await mayWork(db, actor, found, clock))) return NOT_ON_SHIFT

  const detail = { title: found.title, date: found.date }
  await db.batch(
    completed
      ? [
          db
            .update(task)
            .set({ doneBy: actor.personId, doneAt: new Date().toISOString() })
            .where(and(eq(task.id, id), isNull(task.doneAt))),
          auditIfChanged(db, actor, { action: 'task.completed', entity: 'task', entityId: id, detail }),
        ]
      : [
          db.update(task).set({ doneBy: null, doneAt: null }).where(and(eq(task.id, id), isNotNull(task.doneAt))),
          auditIfChanged(db, actor, {
            action: 'task.reopened',
            entity: 'task',
            entityId: id,
            detail: { ...detail, completedBy: found.doneBy, completedAt: found.doneAt },
          }),
        ],
  )
  const saved = await readTask(db, id)
  return saved ? done(saved) : GONE
}

export async function loadRecurring(db: Database): Promise<RecurringTaskView[]> {
  const rows = await db.select().from(recurringTask).where(isNull(recurringTask.removedAt)).orderBy(asc(recurringTask.createdAt))
  return rows.map((row) => ({ id: row.id, locationId: row.locationId, title: row.title, weekdays: weekdaysOf(row.weekdays) }))
}

export async function addRecurring(db: Database, actor: Viewer, input: RecurringTaskInput): Promise<Outcome<{ id: string }>> {
  if (!(await activeLocation(db, input.locationId))) return NO_LOCATION
  const id = crypto.randomUUID()
  await db.batch([
    db.insert(recurringTask).values({ id, locationId: input.locationId, title: input.title, weekdays: weekdayMask(input.weekdays), createdBy: actor.personId }),
    audit(db, actor, { action: 'recurring_task.added', entity: 'recurring_task', entityId: id, detail: { title: input.title, weekdays: input.weekdays } }),
  ])
  return done({ id })
}

/** Stops a recurring task. The tasks it already made stay, done or not. */
export async function removeRecurring(db: Database, actor: Viewer, id: string): Promise<Outcome<{ id: string }>> {
  const [removed] = await db.batch([
    db
      .update(recurringTask)
      .set({ removedAt: new Date().toISOString() })
      .where(and(eq(recurringTask.id, id), isNull(recurringTask.removedAt)))
      .returning({ id: recurringTask.id }),
    auditIfChanged(db, actor, { action: 'recurring_task.removed', entity: 'recurring_task', entityId: id }),
  ])
  return removed.length > 0 ? done({ id }) : refused(404, 'not_found', 'That repeating task no longer exists.')
}
