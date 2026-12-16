import { and, eq, gte, isNull, or, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { PulseCount, PulseResponse, Viewer } from '../shared/api.ts'
import { canDecideTimeOff, roleAtLeast } from '../shared/domain.ts'
import type { ModuleId } from '../shared/modules.ts'
import { todayIn } from '../shared/time.ts'
import type { BusinessRow } from './app.ts'
import type { Principal } from './auth/session.ts'
import { database, type Database } from './db/client.ts'
import { announcement, announcementAck, calendarAccount, person, timeOff } from './db/schema.ts'
import { bootstrapVersion, businessSummary } from './routes/bootstrap.ts'
import { countTrades, tradeCountQuery } from './schedule/trade.ts'

interface Clock {
  now: Date
  timeZone: string
}

/** One count in the pulse: who gets it, the read, and how its rows become a number. */
interface Reading {
  key: PulseCount | 'reads'
  module: ModuleId
  applies: (viewer: Viewer) => boolean
  query: (db: Database, viewer: Viewer, clock: Clock) => BatchItem<'sqlite'>
  count: (rows: never, viewer: Viewer, clock: Clock) => number
}

/**
 * Live posts the person has not read. Each half of the OR is a search of
 * `announcement_expires_idx`, which holds the posts with no last day under NULL,
 * so past posts are never read.
 */
export function unreadCountQuery(db: Database, personId: string, today: string) {
  return db
    .select({ n: sql<number>`count(*)` })
    .from(announcement)
    .where(
      and(
        or(isNull(announcement.expiresOn), gte(announcement.expiresOn, today)),
        sql`NOT EXISTS (SELECT 1 FROM ${announcementAck} WHERE ${announcementAck.announcementId} = ${announcement.id} AND ${announcementAck.personId} = ${personId})`,
      ),
    )
}

const first = (rows: { n: number }[]) => rows[0]?.n ?? 0
const everyone = () => true
const manages = (viewer: Viewer) => roleAtLeast(viewer.role, 'manager')

/**
 * Every count the pulse can give, each with the same rules its page uses.
 * Each is a small indexed read; together they are one D1 batch that writes nothing.
 */
const READINGS: readonly Reading[] = [
  {
    key: 'announcements',
    module: 'announcements',
    applies: everyone,
    query: (db, viewer, clock) => unreadCountQuery(db, viewer.personId, todayIn(clock.timeZone, clock.now)),
    count: first,
  },
  {
    // The newest read's row id: one step down the table's key, and it moves with every read.
    key: 'reads',
    module: 'announcements',
    applies: manages,
    query: (db) => db.select({ n: sql<number>`coalesce(max(rowid), 0)` }).from(announcementAck),
    count: first,
  },
  {
    key: 'timeOff',
    module: 'time_off',
    applies: manages,
    query: (db) =>
      db
        .select({ personId: timeOff.personId, role: person.role })
        .from(timeOff)
        .innerJoin(person, eq(person.id, timeOff.personId))
        .where(eq(timeOff.state, 'requested')),
    count: (rows: { personId: string; role: Viewer['role'] }[], viewer) => rows.filter((request) => canDecideTimeOff(viewer, request)).length,
  },
  {
    key: 'trades',
    module: 'trades',
    applies: everyone,
    query: (db, viewer, clock) => tradeCountQuery(db, viewer, todayIn(clock.timeZone, clock.now)),
    count: (rows: Awaited<ReturnType<typeof tradeCountQuery>>, viewer, clock) => countTrades(rows, viewer, clock.timeZone, clock.now),
  },
  {
    // The settings page's "needs you": the account must be connected again, a change stopped trying, or Google refuses an address.
    key: 'calendar',
    module: 'calendar_sync',
    applies: (viewer) => viewer.role === 'owner',
    query: (db) =>
      db
        .select({
          n: sql<number>`CASE WHEN ${calendarAccount.state} = 'reconnect'
            OR EXISTS (SELECT 1 FROM sync_outbox WHERE failed_at IS NOT NULL)
            OR EXISTS (SELECT 1 FROM calendar_link WHERE problem IS NOT NULL) THEN 1 ELSE 0 END`,
        })
        .from(calendarAccount),
    count: first,
  },
]

/** The pulse for whoever is asking. A shared device gets the version only: every count belongs to one person. */
export async function readPulse(env: Env, principal: Principal, business: BusinessRow, now = new Date()): Promise<PulseResponse> {
  if (principal.kind === 'device') {
    const { name, locationId, locationName } = principal.device
    return { version: bootstrapVersion(true, businessSummary(business, true), { name, locationId, locationName }), counts: {}, reads: null }
  }
  const viewer = principal.viewer
  const clock = { now, timeZone: business.timeZone }
  const db = database(env)
  const due = READINGS.filter((reading) => business.modules.includes(reading.module) && reading.applies(viewer))
  const [head, ...rest] = due.map((reading) => reading.query(db, viewer, clock))
  const results: unknown[] = head ? await db.batch([head, ...rest]) : []
  const counts: PulseResponse['counts'] = {}
  let reads: number | null = null
  due.forEach((reading, index) => {
    const value = reading.count(results[index] as never, viewer, clock)
    if (reading.key === 'reads') reads = value
    else counts[reading.key] = value
  })
  return { version: bootstrapVersion(true, businessSummary(business), viewer), counts, reads }
}
