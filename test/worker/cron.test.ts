import { env } from 'cloudflare:workers'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { RUN_CALLS } from '../../src/worker/calendar/outbox.ts'
import { runCronJobs } from '../../src/worker/cron.ts'
import { addPerson, migrate, seedBusiness } from './support.ts'
import { connectDirectly, countingEnv, eventsOf, googleCalls, outboxCount, settle, useFakeGoogle, type FakeGoogle } from './calendar-support.ts'

const WEEK = '2031-06-02'
/** A tick of the every-minute cron on the Monday of WEEK. */
const tick = (minute: number) => new Date(Date.UTC(2031, 5, 2, 14, minute))

let teoId = ''
let fake: FakeGoogle

/** Puts `count` published shifts for Teo in the outbox. */
async function queueShifts(count: number) {
  const statements = [env.DB.prepare("INSERT INTO schedule_week (id, location_id, week_start, state) VALUES ('loc-main_week', 'loc-main', ?1, 'published')").bind(WEEK)]
  for (let index = 0; index < count; index += 1) {
    statements.push(
      env.DB.prepare("INSERT INTO shift (id, week_id, person_id, date, starts, ends) VALUES (?1, 'loc-main_week', ?2, ?3, ?4, ?5)").bind(
        `cron-shift-${index}`,
        teoId,
        WEEK,
        index * 20,
        index * 20 + 15,
      ),
    )
  }
  statements.push(env.DB.prepare("INSERT INTO sync_outbox (kind, subject_id) SELECT 'shift', id FROM shift"))
  await env.DB.batch(statements)
}

const sessionExists = async () => (await env.DB.prepare("SELECT count(*) AS n FROM session WHERE id = 'expired-session'").first('n')) === 1

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  teoId = await addPerson('teo@example.com', 'staff')
  await env.DB.prepare("INSERT INTO location (id, name, address, position) VALUES ('loc-main', 'Main Street', NULL, 0)").run()
})

beforeEach(async () => {
  fake = useFakeGoogle()
  await env.DB.batch(
    ['sync_outbox', 'calendar_event', 'calendar_link', 'calendar_account', 'shift', 'schedule_week', 'session'].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  )
  await env.DB.prepare("INSERT INTO session (id, person_id, expires_at) VALUES ('expired-session', ?1, '2020-01-01T00:00:00.000Z')").bind(teoId).run()
  await env.DB.prepare("INSERT INTO sync_outbox (kind, subject_id) VALUES ('person', ?1)").bind(teoId).run()
  await connectDirectly(fake)
  await settle()
})

describe('the cron', () => {
  it('sends calendar changes on every tick, and runs the other jobs on each fifth minute only', async () => {
    await queueShifts(1)
    await runCronJobs(env, tick(3))
    expect(eventsOf(fake, 'teo@example.com')).toHaveLength(1)
    expect(await sessionExists(), 'expired sessions wait for the fifth minute').toBe(true)

    await runCronJobs(env, tick(5))
    expect(await sessionExists()).toBe(false)
  })

  it('stays well under the 50 subrequests of the free plan on its busiest tick', async () => {
    await queueShifts(RUN_CALLS * 2)
    const counted = countingEnv()
    const before = googleCalls(fake)
    await runCronJobs(counted.env, tick(10))
    const google = googleCalls(fake) - before
    expect(google).toBe(RUN_CALLS)
    // Five D1 round trips for the other jobs (six when a trade ends), four for the calendar, and its Google calls.
    expect(counted.roundTrips() + google).toBeLessThanOrEqual(25)
    expect(await outboxCount()).toBe(RUN_CALLS)
  })
})
