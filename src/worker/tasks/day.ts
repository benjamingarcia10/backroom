import { and, asc, eq, isNull } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { ChecklistRunView, DayResponse, Viewer } from '../../shared/api.ts'
import { mayWorkOn } from '../../shared/tasks.ts'
import { todayIn, type IsoDate } from '../../shared/time.ts'
import { database, type Database } from '../db/client.ts'
import { business, checklistRun, checklistRunItem, location, person, scheduleWeek, shift, task } from '../db/schema.ts'
import { checklistRunStatements, runItemView } from './checklist.ts'
import { recurringTaskStatements, tasksQuery, taskView } from './recurring.ts'

type Statement = BatchItem<'sqlite'>

/**
 * Everything a date needs before anyone works it: its checklist runs and the
 * tasks of its recurring tasks. Safe to run any number of times.
 */
export function prepareDayStatements(db: Database, date: IsoDate): Statement[] {
  return [...checklistRunStatements(db, date), ...recurringTaskStatements(db, date)]
}

/** The scheduled job: prepares today, in the business's own time zone. */
export async function prepareToday(env: Env, now: Date): Promise<void> {
  const db = database(env)
  const row = await db.select({ timeZone: business.timeZone }).from(business).get()
  if (!row) return
  await db.batch(prepareDayStatements(db, todayIn(row.timeZone, now)) as [Statement, ...Statement[]])
}

export interface DayQuery {
  date: IsoDate
  viewer: Viewer
  timeZone: string
  /** Makes the day's runs and recurring tasks first, when they do not exist yet. Only today is prepared on a read. */
  prepare: boolean
}

/** One day at every active location, in one round trip. */
export async function loadDay(db: Database, query: DayQuery): Promise<DayResponse> {
  const { date, viewer } = query
  const today = todayIn(query.timeZone)
  const reads = [
    db.select({ id: location.id, name: location.name }).from(location).where(isNull(location.archivedAt)).orderBy(asc(location.position), asc(location.createdAt)),
    db.select().from(checklistRun).where(eq(checklistRun.date, date)).orderBy(asc(checklistRun.position), asc(checklistRun.name)),
    db
      .select({ item: checklistRunItem, name: person.displayName })
      .from(checklistRunItem)
      .innerJoin(checklistRun, eq(checklistRun.id, checklistRunItem.runId))
      .leftJoin(person, eq(person.id, checklistRunItem.doneBy))
      .where(eq(checklistRun.date, date))
      .orderBy(asc(checklistRunItem.position)),
    tasksQuery(db, eq(task.date, date)),
    db
      .select({ id: shift.id, personId: shift.personId, personName: person.displayName, starts: shift.starts, ends: shift.ends, locationId: scheduleWeek.locationId })
      .from(shift)
      .innerJoin(scheduleWeek, eq(scheduleWeek.id, shift.weekId))
      .innerJoin(person, eq(person.id, shift.personId))
      .where(and(eq(shift.date, date), eq(scheduleWeek.state, 'published')))
      .orderBy(asc(shift.starts), asc(person.displayName)),
  ] as const
  const prepared = query.prepare ? prepareDayStatements(db, date) : []
  const results = await db.batch([...prepared, ...reads] as unknown as [Statement, ...Statement[]])
  const [locations, runs, items, tasks, shifts] = results.slice(prepared.length) as [
    Awaited<(typeof reads)[0]>,
    Awaited<(typeof reads)[1]>,
    Awaited<(typeof reads)[2]>,
    Awaited<(typeof reads)[3]>,
    Awaited<(typeof reads)[4]>,
  ]

  const runViews: ChecklistRunView[] = runs.map((run) => ({
    id: run.id,
    name: run.name,
    locationId: run.locationId,
    date: run.date,
    items: items.filter((row) => row.item.runId === run.id).map(runItemView),
  }))
  const taskViews = tasks.map(taskView)

  return {
    date,
    today,
    onShift: shifts.some((row) => row.personId === viewer.personId),
    locations: locations.map((place) => {
      const here = shifts.filter((row) => row.locationId === place.id)
      return {
        id: place.id,
        name: place.name,
        canWork: mayWorkOn({ role: viewer.role, scheduledThere: here.some((row) => row.personId === viewer.personId) }, date, today),
        runs: runViews.filter((run) => run.locationId === place.id),
        tasks: taskViews.filter((entry) => entry.locationId === place.id),
        shifts: here.map(({ locationId: _locationId, ...rest }) => rest),
      }
    }),
  }
}
