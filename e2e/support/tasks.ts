import { APP_URL } from '../../playwright.config.ts'
import { demo } from '../../scripts/fixtures/demo.ts'
import { weekIdOf } from '../../src/shared/schedule.ts'
import { addDays, todayIn, weekStartOf, zonedInstant } from '../../src/shared/time.ts'
import { sql } from './database.ts'
import { MAIN_STREET, PEOPLE, type PersonKey } from './schedule.ts'

export const ZONE = demo.business.timeZone
/** Today for the demo business, which is the day the Today page shows. */
export const TODAY = todayIn(ZONE)
export const YESTERDAY = addDays(TODAY, -1)
export const OPENING = 'chk-demo-main-opening'

/**
 * Runs the Worker's scheduled handler through the local runtime, as the cron
 * would at `at`. Keep `at` in the past: the same tick deletes sessions that
 * have expired by then. The default is the latest fifth minute, the tick that
 * runs every job, not only the calendar's.
 */
export async function runCron(at: Date = new Date(Math.floor(Date.now() / 300_000) * 300_000)): Promise<void> {
  const response = await fetch(`${APP_URL}/cdn-cgi/local/scheduled?time=${at.getTime()}`)
  if (!response.ok) throw new Error(`The scheduled handler answered ${response.status}: ${await response.text()}`)
}

/** Nine in the morning of `date`, business time. */
export const morningOf = (date: string) => zonedInstant(date, 9 * 60, ZONE)

/** Puts the person on today's published schedule at Main Street, unless they already are. Returns the shift's id. */
export async function scheduleToday(person: PersonKey, starts = 8 * 60, ends = 12 * 60): Promise<string> {
  return scheduleOn(person, TODAY, MAIN_STREET, starts, ends)
}

/** Puts the person on a published shift at a location on a date, once. */
export async function scheduleOn(person: PersonKey, date: string, locationId: string, starts = 8 * 60, ends = 12 * 60): Promise<string> {
  const personId = PEOPLE[person].id
  const weekStart = weekStartOf(date, demo.business.weekStart)
  const weekId = weekIdOf(locationId, weekStart)
  const existing = await sql(`SELECT id FROM shift WHERE person_id = '${personId}' AND date = '${date}' AND week_id = '${weekId}'`)
  if (existing[0]) return String(existing[0][0])
  await sql(
    `INSERT INTO schedule_week (id, location_id, week_start, state, published_at) VALUES ('${weekId}', '${locationId}', '${weekStart}', 'published', '2026-01-01T00:00:00.000Z')
     ON CONFLICT (id) DO UPDATE SET state = 'published'`,
  )
  const id = `shift-e2e-${person}-${locationId}-${date}`
  await sql(`INSERT INTO shift (id, week_id, person_id, date, starts, ends) VALUES ('${id}', '${weekId}', '${personId}', '${date}', ${starts}, ${ends})`)
  return id
}

/** Takes the person off every shift today, so they open Today as someone not on shift. */
export async function clearToday(person: PersonKey): Promise<void> {
  await sql(`DELETE FROM shift WHERE person_id = '${PEOPLE[person].id}' AND date = '${TODAY}'`)
}

/** Ticks one item of a day's run straight in the database, as if `person` had ticked it at the UTC timestamp `at`. */
export async function tickedBy(person: PersonKey, label: string, date = TODAY, at = `${date}T15:05:00.000Z`): Promise<void> {
  await sql(
    `UPDATE checklist_run_item SET done_by = '${PEOPLE[person].id}', done_at = '${at}'
     WHERE label = '${label.replaceAll("'", "''")}' AND run_id IN (SELECT id FROM checklist_run WHERE date = '${date}')`,
  )
}
