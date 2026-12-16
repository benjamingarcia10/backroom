import { and, asc, between, eq, isNull } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { ChecklistRunView, DayResponse, Viewer } from '../../shared/api.ts'
import { mayWorkOn, roleAtLeast, workingDate } from '../../shared/domain.ts'
import { addDays, todayIn, type IsoDate } from '../../shared/time.ts'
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
  const row = await db.select({ timeZone: business.timeZone, modules: business.modules }).from(business).get()
  if (!row?.modules.includes('tasks')) return
  await db.batch(prepareDayStatements(db, todayIn(row.timeZone, now)) as [Statement, ...Statement[]])
}

export interface DayQuery {
  date: IsoDate
  /** Whose shifts decide `onShift` and `canWork`. Null for a shared device, which has none. */
  viewer: Pick<Viewer, 'role'> & { personId: string | null }
  timeZone: string
  /** Makes the day's runs and recurring tasks first, when they do not exist yet. Only today is prepared on a read. */
  prepare: boolean
  now?: Date
}

/** One day at every active location, in one round trip. */
export async function loadDay(db: Database, query: DayQuery): Promise<DayResponse> {
  return (await readDay(db, query)).day
}

/**
 * Today for the signed-in person. Staff whose shift dated yesterday is still
 * open by `shiftDayOpen` get yesterday instead, so a closing shift that runs
 * past midnight can finish that day's checklists. The extra read happens only then.
 */
export async function loadToday(db: Database, viewer: Viewer, timeZone: string, now = new Date()): Promise<DayResponse> {
  const date = todayIn(timeZone, now)
  const { day, viewerShiftsDayBefore } = await readDay(db, { date, viewer, timeZone, prepare: true, now })
  const working = workingDate(viewer.role, viewerShiftsDayBefore, now, timeZone)
  return ownPart(working === date ? day : await loadDay(db, { date: working, viewer, timeZone, prepare: false, now }), viewer)
}

/**
 * What staff see of a day when the business has several locations: only the
 * places where they may work it. A task given to them sits on their shift, so
 * it is always at one of those places. A manager, and anyone in a business
 * with one location, sees the whole day.
 */
function ownPart(day: DayResponse, viewer: Viewer): DayResponse {
  if (roleAtLeast(viewer.role, 'manager') || day.locations.length < 2) return day
  return { ...day, locations: day.locations.filter((place) => place.canWork) }
}

/**
 * Today at a shared device's own location, and nowhere else. Anyone there may
 * try to tick, so `canWork` is true; the PIN then names the person, and the
 * Worker applies the shift rule to them.
 */
export async function loadDeviceToday(db: Database, place: { locationId: string }, timeZone: string, now = new Date()): Promise<DayResponse> {
  const date = todayIn(timeZone, now)
  const { day } = await readDay(db, { date, viewer: { personId: null, role: 'staff' }, timeZone, prepare: true, now })
  return {
    ...day,
    locations: day.locations.filter((entry) => entry.id === place.locationId).map((entry) => ({ ...entry, canWork: true })),
  }
}

async function readDay(db: Database, query: DayQuery) {
  const { date, viewer } = query
  const now = query.now ?? new Date()
  const today = todayIn(query.timeZone, now)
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
      .select({ id: shift.id, personId: shift.personId, personName: person.displayName, date: shift.date, starts: shift.starts, ends: shift.ends, locationId: scheduleWeek.locationId })
      .from(shift)
      .innerJoin(scheduleWeek, eq(scheduleWeek.id, shift.weekId))
      .innerJoin(person, eq(person.id, shift.personId))
      .where(and(between(shift.date, addDays(date, -1), date), eq(scheduleWeek.state, 'published')))
      .orderBy(asc(shift.starts), asc(person.displayName)),
  ] as const
  const prepared = query.prepare ? prepareDayStatements(db, date) : []
  const results = await db.batch([...prepared, ...reads] as unknown as [Statement, ...Statement[]])
  const [locations, runs, items, tasks, nearShifts] = results.slice(prepared.length) as [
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
  const shifts = nearShifts.filter((row) => row.date === date)
  const viewerShiftsDayBefore = nearShifts.filter((row) => row.date !== date && row.personId === viewer.personId)

  const day: DayResponse = {
    date,
    today,
    onShift: shifts.some((row) => row.personId === viewer.personId),
    locations: locations.map((place) => {
      const here = shifts.filter((row) => row.locationId === place.id)
      return {
        id: place.id,
        name: place.name,
        canWork: mayWorkOn({ role: viewer.role, shiftsThere: here.filter((row) => row.personId === viewer.personId) }, date, now, query.timeZone),
        runs: runViews.filter((run) => run.locationId === place.id),
        tasks: taskViews.filter((entry) => entry.locationId === place.id),
        shifts: here.map(({ locationId: _locationId, date: _date, ...rest }) => rest),
      }
    }),
  }
  return { day, viewerShiftsDayBefore }
}
