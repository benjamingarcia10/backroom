/**
 * Shift trades and cover. `trade.state` changes only here: `nextTradeState`
 * is the state machine, and every write names the state it read inside its
 * statement, so two people answering at once cannot both land. Approving a
 * trade moves the shift through `updateShift`, in the same batch.
 */
import { and, asc, eq, gte, inArray, lte, ne, or, sql, type SQL } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core'
import type { TradeCoworkersResponse, TradeSaved, TradesResponse, TradeView, Viewer } from '../../shared/api.ts'
import { conflictReason, findConflicts, type Conflict } from '../../shared/conflicts.ts'
import { mayActOnTrade, roleAtLeast, TRADE_ACTIONS, type Role, type TradeAction, type TradeState } from '../../shared/domain.ts'
import type { TradeDecisionInput, TradeOfferInput } from '../../shared/schemas.ts'
import { addDays, shiftInstants, todayIn, type IsoDate } from '../../shared/time.ts'
import { auditIfChanged } from '../audit.ts'
import { database, type Database } from '../db/client.ts'
import { business, location, person, scheduleWeek, shift, trade } from '../db/schema.ts'
import { approvedTimeOffBetween, availabilityOf } from './read.ts'
import { conflictsIfWorkedBy, updateShift, type Refusal } from './shifts.ts'

type Statement = BatchItem<'sqlite'>

export type TradeEvent = TradeAction | 'expire'

const transitions: Record<TradeState, Partial<Record<TradeEvent, TradeState>>> = {
  offered: { accept: 'accepted', decline: 'declined', cancel: 'cancelled', expire: 'expired' },
  accepted: { approve: 'approved', decline: 'declined', cancel: 'cancelled', expire: 'expired' },
  approved: {},
  declined: {},
  cancelled: {},
  expired: {},
}

/** The state a trade moves to, or null when the event is not allowed from where it is. */
export function nextTradeState(current: TradeState, event: TradeEvent): TradeState | null {
  return transitions[current][event] ?? null
}

const OPEN_STATES: TradeState[] = ['offered', 'accepted']

export type TradeOutcome<Value> = { ok: true; value: Value } | { ok: false; refusal: TradeRefusal }
export interface TradeRefusal extends Omit<Refusal, 'status'> {
  status: Refusal['status'] | 403
}

const refused = (status: TradeRefusal['status'], code: string, message: string, field?: string): TradeOutcome<never> => ({
  ok: false,
  refusal: field ? { status, code, message, fields: { [field]: message } } : { status, code, message },
})

const NOT_FOUND = refused(404, 'not_found', 'That trade no longer exists. Reload to see the latest.')
const FORBIDDEN = refused(403, 'forbidden', 'You cannot do that to this trade.')
const EXPIRED = refused(409, 'expired', 'This shift has already started, so the offer has expired.')

const ALREADY: Record<TradeState, string> = {
  offered: 'Nobody has taken this shift yet.',
  accepted: 'Someone has already taken this shift. It is waiting for a manager.',
  approved: 'This trade was already approved.',
  declined: 'This trade was declined.',
  cancelled: 'This offer was cancelled.',
  expired: 'This offer expired when the shift started.',
}

const AUDIT_ACTIONS: Record<TradeEvent, `trade.${string}`> = {
  accept: 'trade.accepted',
  approve: 'trade.approved',
  decline: 'trade.declined',
  cancel: 'trade.cancelled',
  expire: 'trade.expired',
}

const utcNow = sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
const isoNow = () => new Date().toISOString()

/** True once the shift has started, in the business time zone. An offer cannot be taken after that. */
function hasStarted(row: { date: IsoDate; starts: number; ends: number }, timeZone: string, now: Date): boolean {
  return shiftInstants(row.date, row.starts, row.ends, timeZone).start.getTime() <= now.getTime()
}

const nameOf = (column: AnySQLiteColumn) => sql`(SELECT display_name FROM person WHERE id = ${column})`
const roleOf = (column: AnySQLiteColumn) => sql`(SELECT role FROM person WHERE id = ${column})`

/**
 * One trade with its shift and the people in it. A D1 batch keys a row by
 * column name, so every column that could share a name with another has its
 * own alias.
 */
const tradeColumns = {
  id: trade.id,
  state: trade.state,
  note: trade.note,
  fromPersonId: trade.fromPersonId,
  toPersonId: trade.toPersonId,
  takerId: trade.takerId,
  decisionNote: trade.decisionNote,
  updatedAt: trade.updatedAt,
  shiftId: trade.shiftId,
  shiftPersonId: sql<string>`${shift.personId}`.as('shift_person_id'),
  date: sql<IsoDate>`${shift.date}`.as('shift_date'),
  starts: sql<number>`${shift.starts}`.as('shift_starts'),
  ends: sql<number>`${shift.ends}`.as('shift_ends'),
  shiftNote: sql<string | null>`${shift.note}`.as('shift_note'),
  version: sql<number>`${shift.version}`.as('shift_version'),
  published: sql<number>`${scheduleWeek.state} = 'published'`.as('week_published'),
  locationId: sql<string>`${scheduleWeek.locationId}`.as('location_id'),
  locationName: sql<string>`${location.name}`.as('location_name'),
  fromName: sql<string>`${nameOf(trade.fromPersonId)}`.as('from_name'),
  fromRole: sql<Role>`${roleOf(trade.fromPersonId)}`.as('from_role'),
  toName: sql<string | null>`${nameOf(trade.toPersonId)}`.as('to_name'),
  takerName: sql<string | null>`${nameOf(trade.takerId)}`.as('taker_name'),
  takerRole: sql<Role | null>`${roleOf(trade.takerId)}`.as('taker_role'),
  decidedByName: sql<string | null>`${nameOf(trade.decidedBy)}`.as('decided_by_name'),
}

function tradesWhere(db: Database, condition: SQL | undefined) {
  return db
    .select(tradeColumns)
    .from(trade)
    .innerJoin(shift, eq(trade.shiftId, shift.id))
    .innerJoin(scheduleWeek, eq(shift.weekId, scheduleWeek.id))
    .innerJoin(location, eq(scheduleWeek.locationId, location.id))
    .where(condition)
}

type TradeRow = Awaited<ReturnType<typeof tradesWhere>>[number]

const partiesOf = (row: TradeRow) => ({
  state: row.state,
  fromPersonId: row.fromPersonId,
  fromRole: row.fromRole,
  toPersonId: row.toPersonId,
  takerId: row.takerId,
  takerRole: row.takerRole,
})

const shiftOf = (row: TradeRow) => ({ id: row.shiftId, date: row.date, starts: row.starts, ends: row.ends })

/** Whether the offer still stands for the shift it names: the shift is still the offering person's, on a published week. */
const stillStands = (row: TradeRow) => row.shiftPersonId === row.fromPersonId && Boolean(row.published)

function actionsFor(viewer: Viewer, row: TradeRow): TradeAction[] {
  return TRADE_ACTIONS.filter((action) => nextTradeState(row.state, action) !== null && mayActOnTrade(viewer, partiesOf(row), action))
}

function view(viewer: Viewer, row: TradeRow, conflicts: Conflict[] = []): TradeView {
  const open = OPEN_STATES.includes(row.state)
  return {
    id: row.id,
    state: row.state,
    shift: {
      id: row.shiftId,
      date: row.date,
      starts: row.starts,
      ends: row.ends,
      note: row.shiftNote,
      locationId: row.locationId,
      locationName: row.locationName,
    },
    from: { id: row.fromPersonId, displayName: row.fromName },
    to: row.toPersonId ? { id: row.toPersonId, displayName: row.toName ?? '' } : null,
    taker: row.takerId ? { id: row.takerId, displayName: row.takerName ?? '' } : null,
    note: row.note,
    decidedByName: row.decidedByName,
    decisionNote: row.decisionNote,
    updatedAt: row.updatedAt,
    actions: open && stillStands(row) ? actionsFor(viewer, row) : [],
    conflicts,
  }
}

const bySoonest = (a: TradeRow, b: TradeRow) => a.date.localeCompare(b.date) || a.starts - b.starts

/** The writes that move a trade from the state it was read in. Each names that state, and its audit record follows only if it landed. */
function transition(
  db: Database,
  actor: Pick<Viewer, 'personId'> | null,
  row: Pick<TradeRow, 'id' | 'state' | 'shiftId' | 'fromPersonId' | 'takerId'>,
  event: TradeEvent,
  set: Partial<typeof trade.$inferInsert> = {},
  also?: SQL,
): Statement[] {
  const next = nextTradeState(row.state, event)
  if (!next) throw new Error(`A trade cannot ${event} from ${row.state}`)
  return [
    db
      .update(trade)
      .set({ ...set, state: next, updatedAt: utcNow })
      .where(and(eq(trade.id, row.id), eq(trade.state, row.state), also))
      .returning({ id: trade.id, state: trade.state }),
    auditIfChanged(db, actor, {
      action: AUDIT_ACTIONS[event],
      entity: 'trade',
      entityId: row.id,
      detail: { shiftId: row.shiftId, fromPersonId: row.fromPersonId, takerId: set.takerId ?? row.takerId, from: row.state },
    }),
  ]
}

/** At most this many offers expire in one go, which keeps a batch small. The next tick takes the rest. */
const EXPIRE_LIMIT = 40

/** Moves every open trade whose shift has started to expired. Safe to run any number of times. */
export async function expireStartedTrades(db: Database, timeZone: string, now: Date): Promise<number> {
  const rows = await db
    .select({
      id: trade.id,
      state: trade.state,
      shiftId: trade.shiftId,
      fromPersonId: trade.fromPersonId,
      takerId: trade.takerId,
      date: shift.date,
      starts: shift.starts,
      ends: shift.ends,
    })
    .from(trade)
    .innerJoin(shift, eq(trade.shiftId, shift.id))
    // A shift dated after today has not started yet.
    .where(and(inArray(trade.state, OPEN_STATES), lte(shift.date, todayIn(timeZone, now))))
    .orderBy(asc(shift.date))
    .limit(EXPIRE_LIMIT)
  const started = rows.filter((row) => hasStarted(row, timeZone, now))
  if (started.length === 0) return 0
  await db.batch(started.flatMap((row) => transition(db, null, row, 'expire')) as [Statement, ...Statement[]])
  return started.length
}

/** The scheduled job. */
export async function expireTrades(env: Env, now: Date): Promise<void> {
  const db = database(env)
  const row = await db.select({ timeZone: business.timeZone }).from(business).get()
  if (row) await expireStartedTrades(db, row.timeZone, now)
}

/** How long a closed trade stays in the lists of the people in it. */
const RECENT_DAYS = 14
const LIST_LIMIT = 100

/**
 * Everything the trades page shows the signed-in person, in one round trip
 * after offers whose shift has started are expired. An offer to anyone is
 * shown only to people free to work it.
 */
export async function listTrades(db: Database, viewer: Viewer, timeZone: string, now: Date): Promise<TradesResponse> {
  await expireStartedTrades(db, timeZone, now)
  const today = todayIn(timeZone, now)
  const me = viewer.personId
  const manages = roleAtLeast(viewer.role, 'manager')
  const recent = new Date(now.getTime() - RECENT_DAYS * 86_400_000).toISOString()
  // In SQLite a negative limit is no limit, so staff get the same batch with nothing in the manager's parts.
  const managerRows = manages ? LIST_LIMIT : 0
  const takers = db.select({ id: trade.takerId }).from(trade).where(eq(trade.state, 'accepted'))

  const [available, mine, waiting, nearby, rules, timeOff] = await db.batch([
    tradesWhere(
      db,
      and(
        eq(trade.state, 'offered'),
        ne(trade.fromPersonId, me),
        or(sql`${trade.toPersonId} IS NULL`, eq(trade.toPersonId, me)),
        eq(scheduleWeek.state, 'published'),
        sql`${shift.personId} = ${trade.fromPersonId}`,
      ),
    ).limit(LIST_LIMIT),
    tradesWhere(
      db,
      and(
        or(eq(trade.fromPersonId, me), eq(trade.takerId, me)),
        or(inArray(trade.state, OPEN_STATES), gte(trade.updatedAt, recent)),
      ),
    ).limit(LIST_LIMIT),
    tradesWhere(db, and(eq(trade.state, 'accepted'), sql`${shift.personId} = ${trade.fromPersonId}`)).limit(managerRows),
    db
      .select({ id: shift.id, personId: shift.personId, date: shift.date, starts: shift.starts, ends: shift.ends })
      .from(shift)
      .where(and(gte(shift.date, addDays(today, -1)), manages ? or(eq(shift.personId, me), inArray(shift.personId, takers)) : eq(shift.personId, me)))
      .limit(5000),
    availabilityOf(db, manages ? undefined : [me]),
    approvedTimeOffBetween(db, addDays(today, -1), '9999-12-31', manages ? undefined : [me]),
  ])
  const context = { shifts: nearby, rules, timeOff }
  const conflictsOf = (row: TradeRow, personId: string) => findConflicts([{ ...shiftOf(row), personId }], context)

  return {
    today,
    available: available
      .toSorted(bySoonest)
      .flatMap((row) => {
        const conflicts = conflictsOf(row, me)
        return row.toPersonId === null && conflicts.length > 0 ? [] : [view(viewer, row, conflicts)]
      }),
    mine: mine
      .toSorted((a, b) => Number(OPEN_STATES.includes(b.state)) - Number(OPEN_STATES.includes(a.state)) || bySoonest(a, b))
      .map((row) => view(viewer, row)),
    waiting: waiting.toSorted(bySoonest).map((row) => view(viewer, row, row.takerId ? conflictsOf(row, row.takerId) : [])),
  }
}

/** The number for the navigation: offers the person can take, and for a manager the trades they can answer. */
export async function tradeCount(db: Database, viewer: Viewer, timeZone: string, now: Date): Promise<number> {
  const { available, waiting } = await listTrades(db, viewer, timeZone, now)
  return available.length + waiting.filter((entry) => entry.actions.includes('approve')).length
}

async function shiftForOffer(db: Database, viewer: Viewer, shiftId: string, timeZone: string, now: Date) {
  const row = await db
    .select({
      id: shift.id,
      personId: shift.personId,
      date: shift.date,
      starts: shift.starts,
      ends: shift.ends,
      version: shift.version,
      weekState: scheduleWeek.state,
    })
    .from(shift)
    .innerJoin(scheduleWeek, eq(shift.weekId, scheduleWeek.id))
    .where(eq(shift.id, shiftId))
    .get()
  // Staff never see a draft week, so its shifts are answered as missing.
  if (!row || (row.weekState !== 'published' && row.personId !== viewer.personId)) {
    return refused(404, 'not_found', 'That shift no longer exists. Reload to see the latest schedule.', 'shiftId')
  }
  if (row.personId !== viewer.personId) return refused(403, 'forbidden', 'You can only offer your own shifts.', 'shiftId')
  if (row.weekState !== 'published') return refused(409, 'not_published', 'This shift is not on the published schedule yet.', 'shiftId')
  if (hasStarted(row, timeZone, now)) return refused(409, 'started', 'This shift has already started, so it cannot be offered.', 'shiftId')
  return { ok: true as const, value: row }
}

/** Coworkers who could work one of the signed-in person's shifts, to offer it to by name. */
export async function freeCoworkers(
  db: Database,
  viewer: Viewer,
  shiftId: string,
  timeZone: string,
  now: Date,
): Promise<TradeOutcome<TradeCoworkersResponse>> {
  const found = await shiftForOffer(db, viewer, shiftId, timeZone, now)
  if (!found.ok) return found
  const subject = found.value
  const [people, nearby, rules, timeOff] = await db.batch([
    db
      .select({ id: person.id, displayName: person.displayName })
      .from(person)
      .where(and(ne(person.state, 'removed'), ne(person.id, viewer.personId)))
      .orderBy(asc(person.displayName)),
    db
      .select({ id: shift.id, personId: shift.personId, date: shift.date, starts: shift.starts, ends: shift.ends })
      .from(shift)
      .where(and(gte(shift.date, addDays(subject.date, -1)), lte(shift.date, addDays(subject.date, 1)))),
    availabilityOf(db),
    approvedTimeOffBetween(db, addDays(subject.date, -1), addDays(subject.date, 1)),
  ])
  const context = { shifts: nearby, rules, timeOff }
  const coworkers = people.filter((member) => findConflicts([{ ...subject, personId: member.id }], context).length === 0)
  return { ok: true, value: { coworkers } }
}

/** Offers one of the signed-in person's shifts to a named coworker, or to anyone free to work it. */
export async function offerShift(
  db: Database,
  viewer: Viewer,
  input: TradeOfferInput,
  timeZone: string,
  now: Date,
): Promise<TradeOutcome<TradeSaved>> {
  const found = await shiftForOffer(db, viewer, input.shiftId, timeZone, now)
  if (!found.ok) return found
  const subject = found.value
  if (input.toPersonId) {
    const to = await db.select({ state: person.state }).from(person).where(eq(person.id, input.toPersonId)).get()
    if (!to || to.state === 'removed' || input.toPersonId === viewer.personId) {
      return refused(400, 'invalid', 'Choose a coworker from the list.', 'toPersonId')
    }
    if ((await conflictsIfWorkedBy(db, subject, input.toPersonId)).length > 0) {
      return refused(409, 'conflicts', 'That coworker is not free to work this shift. Choose someone else, or offer it to anyone.', 'toPersonId')
    }
  }

  const id = crypto.randomUUID()
  const [inserted] = await db.batch([
    db
      .insert(trade)
      .select(
        sql`SELECT ${id}, ${subject.id}, ${viewer.personId}, ${input.toPersonId}, NULL, ${input.note}, 'offered', NULL, NULL, NULL, ${utcNow}, ${utcNow}
          WHERE NOT EXISTS (SELECT 1 FROM trade WHERE shift_id = ${subject.id} AND state IN ('offered', 'accepted'))
            AND EXISTS (SELECT 1 FROM shift WHERE id = ${subject.id} AND person_id = ${viewer.personId} AND version = ${subject.version})`,
      )
      .returning({ id: trade.id, state: trade.state }),
    auditIfChanged(db, viewer, {
      action: 'trade.offered',
      entity: 'trade',
      entityId: id,
      detail: { shiftId: subject.id, toPersonId: input.toPersonId },
    }),
  ])
  const row = inserted[0]
  if (!row) return refused(409, 'already_offered', 'This shift is already on offer. Cancel that offer first to change it.', 'shiftId')
  return { ok: true, value: row }
}

async function tradeById(db: Database, id: string): Promise<TradeRow | undefined> {
  return (await tradesWhere(db, eq(trade.id, id)).limit(1))[0]
}

/** Why a write that named the state it read changed nothing: someone else got there first. */
async function lost(db: Database, id: string): Promise<TradeOutcome<never>> {
  const now = await db.select({ state: trade.state }).from(trade).where(eq(trade.id, id)).get()
  if (!now) return NOT_FOUND
  return refused(409, 'stale', `Someone else just changed this trade. ${ALREADY[now.state]}`)
}

/**
 * Checks shared by every step a person takes: the trade exists, the person
 * may take the step, the state allows it, and the offer still stands. An
 * open offer whose shift has started is expired on the spot and refused.
 */
async function prepare(db: Database, viewer: Viewer, id: string, action: TradeAction, timeZone: string, now: Date): Promise<TradeOutcome<TradeRow>> {
  const row = await tradeById(db, id)
  if (!row) return NOT_FOUND
  if (!mayActOnTrade(viewer, partiesOf(row), action)) return FORBIDDEN
  if (!nextTradeState(row.state, action)) return refused(409, 'not_allowed', ALREADY[row.state])
  if ((action === 'accept' || action === 'approve') && !stillStands(row)) return refused(409, 'stale', 'This shift has changed hands since it was offered. Reload to see the latest.')
  if (action !== 'cancel' && action !== 'decline' && hasStarted(row, timeZone, now)) {
    await db.batch(transition(db, null, row, 'expire') as [Statement, ...Statement[]])
    return EXPIRED
  }
  return { ok: true, value: row }
}

/** Takes an offered shift. A person with a conflict cannot take it: only a manager may schedule someone over one. */
export async function acceptTrade(db: Database, viewer: Viewer, id: string, timeZone: string, now: Date): Promise<TradeOutcome<TradeSaved>> {
  const found = await prepare(db, viewer, id, 'accept', timeZone, now)
  if (!found.ok) return found
  const row = found.value
  const conflicts = await conflictsIfWorkedBy(db, shiftOf(row), viewer.personId)
  if (conflicts.length > 0) {
    const reasons = conflicts.map((conflict) => conflictReason(conflict, viewer.displayName, 'en-US')).join(' ')
    return { ok: false, refusal: { status: 409, code: 'conflicts', message: `You cannot take this shift. ${reasons}`, conflicts } }
  }
  const [updated] = await db.batch(
    transition(
      db,
      viewer,
      row,
      'accept',
      { takerId: viewer.personId },
      // The shift must still be the one that was offered, to the person who offered it.
      sql`EXISTS (SELECT 1 FROM shift WHERE id = ${row.shiftId} AND person_id = ${row.fromPersonId} AND version = ${row.version})`,
    ) as [Statement, ...Statement[]],
  )
  const saved = (updated as TradeSaved[])[0]
  return saved ? { ok: true, value: saved } : lost(db, id)
}

/**
 * Approves an accepted trade, which moves the shift to the taker through
 * `updateShift`, so it gets the same conflict check, version bump and task
 * handling as any other change. The trade and the shift change in one batch.
 * A conflict of the taker is refused with the list, and the manager may
 * approve again with `override` to schedule them over it.
 */
async function approve(db: Database, viewer: Viewer, row: TradeRow, input: TradeDecisionInput): Promise<TradeOutcome<TradeSaved>> {
  const takerId = row.takerId as string
  const accepted = sql`EXISTS (SELECT 1 FROM trade WHERE id = ${row.id} AND state = 'accepted' AND taker_id = ${takerId})`
  const moved = sql`EXISTS (SELECT 1 FROM shift WHERE id = ${row.shiftId} AND person_id = ${takerId} AND version = ${row.version + 1})`
  const decision = { decidedBy: viewer.personId, decidedAt: isoNow(), decisionNote: input.note }
  const outcome = await updateShift(
    db,
    viewer,
    row.shiftId,
    { version: row.version, personId: takerId, date: row.date, starts: row.starts, ends: row.ends, note: row.shiftNote, override: input.override },
    { requires: accepted, after: transition(db, viewer, row, 'approve', decision, moved) },
  )
  if (outcome.ok) return { ok: true, value: { id: row.id, state: 'approved' } }
  if (outcome.refusal.code === 'stale') return lost(db, row.id)
  if (outcome.refusal.code === 'conflicts') {
    return { ok: false, refusal: { ...outcome.refusal, message: `${outcome.refusal.message} Approve anyway to schedule them over it.` } }
  }
  return outcome
}

/** Approves, declines or cancels a trade, for whoever may. */
export async function decideTrade(
  db: Database,
  viewer: Viewer,
  id: string,
  action: Exclude<TradeAction, 'accept'>,
  input: TradeDecisionInput,
  timeZone: string,
  clock: Date,
): Promise<TradeOutcome<TradeSaved>> {
  const found = await prepare(db, viewer, id, action, timeZone, clock)
  if (!found.ok) return found
  const row = found.value
  if (action === 'approve') return approve(db, viewer, row, input)
  const set = action === 'decline' ? { decidedBy: viewer.personId, decidedAt: isoNow(), decisionNote: input.note } : {}
  const [updated] = await db.batch(transition(db, viewer, row, action, set) as [Statement, ...Statement[]])
  const saved = (updated as TradeSaved[])[0]
  return saved ? { ok: true, value: saved } : lost(db, id)
}
