import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { ApiError, HoursReport, PulseResponse, TradeCoworkersResponse, TradeSaved, TradesResponse, TradeView } from '../../src/shared/api.ts'
import { canDecideTrade, mayActOnTrade, TRADE_ACTIONS, TRADE_STATES, type TradeState } from '../../src/shared/domain.ts'
import { addDays, todayIn, weekStartOf, zonedInstant } from '../../src/shared/time.ts'
import { runCronJobs } from '../../src/worker/cron.ts'
import { weekIdOf } from '../../src/worker/schedule/week.ts'
import { nextTradeState, type TradeEvent } from '../../src/worker/schedule/trade.ts'
import { addPerson, auditActions, call, cookieFor, errorCode, migrate, seedBusiness, signIn } from './support.ts'

const ZONE = 'America/Chicago'
const EVENTS: TradeEvent[] = [...TRADE_ACTIONS, 'expire', 'shift_changed']

/** Every state against every event. Anything not listed here is illegal. */
const LEGAL: Partial<Record<TradeState, Partial<Record<TradeEvent, TradeState>>>> = {
  offered: { accept: 'accepted', decline: 'declined', cancel: 'cancelled', expire: 'expired', shift_changed: 'changed' },
  accepted: { approve: 'approved', decline: 'declined', cancel: 'cancelled', expire: 'expired', shift_changed: 'changed' },
}
const PAIRS = TRADE_STATES.flatMap((state) => EVENTS.map((event) => ({ state, event, next: LEGAL[state]?.[event] ?? null })))

const ownerId = 'per-owner@example.com'
const managerId = 'per-manager@example.com'
const staffId = 'per-staff@example.com'
const otherId = 'per-other@example.com'
const thirdId = 'per-third@example.com'
const cookies: Record<'owner' | 'manager' | 'staff' | 'other' | 'third', string | undefined> = {
  owner: undefined,
  manager: undefined,
  staff: undefined,
  other: undefined,
  third: undefined,
}

const today = todayIn(ZONE)
/** Far enough ahead that no shift has started, and each test gets days of its own. */
let nextDay = 30
const freshDay = () => addDays(today, nextDay++)

async function publishedShift(personId: string, date: string, starts = 9 * 60, ends = 17 * 60): Promise<string> {
  const weekId = weekIdOf('loc-main', weekStartOf(date, 1))
  await env.DB.prepare(
    `INSERT INTO schedule_week (id, location_id, week_start, state) VALUES (?, 'loc-main', ?, 'published')
     ON CONFLICT (id) DO UPDATE SET state = 'published'`,
  )
    .bind(weekId, weekStartOf(date, 1))
    .run()
  const id = crypto.randomUUID()
  await env.DB.prepare('INSERT INTO shift (id, week_id, person_id, date, starts, ends) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, weekId, personId, date, starts, ends)
    .run()
  return id
}

async function seededTrade(state: TradeState, options: { from?: string; to?: string | null; taker?: string | null; date?: string } = {}) {
  const shiftId = await publishedShift(options.from ?? staffId, options.date ?? freshDay())
  const id = crypto.randomUUID()
  const taker = options.taker === undefined ? (state === 'offered' ? null : ownerId) : options.taker
  await env.DB.prepare('INSERT INTO trade (id, shift_id, shift_version, from_person_id, to_person_id, taker_id, state) VALUES (?, ?, 1, ?, ?, ?, ?)')
    .bind(id, shiftId, options.from ?? staffId, options.to === undefined ? ownerId : options.to, taker, state)
    .run()
  return { id, shiftId }
}

const post = (path: string, body: unknown, cookie: string | undefined) => call(path, { method: 'POST', cookie, body })
const offer = (shiftId: string, cookie = cookies.staff, toPersonId: string | null = null) => post('/api/trades', { shiftId, toPersonId }, cookie)
const act = (id: string, action: string, cookie: string | undefined, body: unknown = {}) => post(`/api/trades/${id}/${action}`, body, cookie)
const stateOf = async (id: string) => (await env.DB.prepare('SELECT state FROM trade WHERE id = ?').bind(id).first<{ state: string }>())?.state
const ownerOf = async (shiftId: string) =>
  (await env.DB.prepare('SELECT person_id, version FROM shift WHERE id = ?').bind(shiftId).first<{ person_id: string; version: number }>()) ?? null
const list = async (cookie: string | undefined) => (await (await call('/api/trades', { cookie })).json()) as TradesResponse
const ids = (views: TradeView[]) => views.map((entry) => entry.id)
const countOf = async (cookie: string | undefined) => ((await (await call('/api/pulse', { cookie })).json()) as PulseResponse).counts.trades ?? 0
const mineOf = async (cookie: string | undefined, id: string) => (await list(cookie)).mine.find((entry) => entry.id === id)

/** A manager's edit in the schedule editor, which bumps the shift's version. */
async function editShift(shiftId: string, changes: { personId?: string; starts?: number; ends?: number }) {
  const current = await env.DB.prepare('SELECT person_id, date, starts, ends, version FROM shift WHERE id = ?')
    .bind(shiftId)
    .first<{ person_id: string; date: string; starts: number; ends: number; version: number }>()
  const response = await call(`/api/schedule/shifts/${shiftId}`, {
    method: 'PUT',
    cookie: cookies.manager,
    body: { personId: current?.person_id, date: current?.date, starts: current?.starts, ends: current?.ends, note: null, version: current?.version, ...changes },
  })
  expect(response.status).toBe(200)
}

const rowCounts = async () =>
  await env.DB.prepare("SELECT (SELECT count(*) FROM audit_event) AS audits, (SELECT group_concat(id || ':' || state || ':' || updated_at) FROM (SELECT * FROM trade ORDER BY id)) AS trades").first()

async function offered(shiftId: string, cookie = cookies.staff, toPersonId: string | null = null): Promise<string> {
  const response = await offer(shiftId, cookie, toPersonId)
  expect(response.status).toBe(201)
  return ((await response.json()) as TradeSaved).id
}

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  cookies.owner = await cookieFor('owner')
  cookies.manager = await cookieFor('manager')
  cookies.staff = await cookieFor('staff')
  for (const name of ['other', 'third'] as const) {
    await addPerson(`${name}@example.com`, 'staff')
    cookies[name] = (await signIn(`${name}@example.com`)).cookie ?? undefined
  }
  await env.DB.prepare("INSERT INTO location (id, name, position) VALUES ('loc-main', 'Main Street', 0)").run()
})

describe('nextTradeState', () => {
  it.each(PAIRS)('$state, $event: $next', ({ state, event, next }) => {
    expect(nextTradeState(state, event)).toBe(next)
  })
})

describe('each transition through the API', () => {
  const PEOPLE_PAIRS = PAIRS.filter((pair) => pair.event !== 'expire' && pair.event !== 'shift_changed')

  it.each(PEOPLE_PAIRS)('$state, $event: $next', async ({ state, event, next }) => {
    // The owner may decide anything, and the offer names them, so only the state decides the answer.
    const { id, shiftId } = await seededTrade(state)
    const response = await act(id, event, cookies.owner)
    if (next) {
      expect(response.status).toBe(200)
      expect(((await response.json()) as TradeSaved).state).toBe(next)
    } else {
      expect(response.status).toBe(409)
      expect(await errorCode(response)).toBe('not_allowed')
    }
    expect(await stateOf(id)).toBe(next ?? state)
    expect((await ownerOf(shiftId))?.person_id).toBe(next === 'approved' ? ownerId : staffId)
  })

  it('records each change once', async () => {
    const actions = await auditActions()
    for (const [action, times] of [
      ['trade.accepted', 1],
      ['trade.approved', 1],
      ['trade.declined', 2],
      ['trade.cancelled', 2],
    ] as const) {
      expect(actions.filter((entry) => entry === action), action).toHaveLength(times)
    }
  })

  it('answers 404 for a trade that does not exist', async () => {
    expect((await act('nothing', 'accept', cookies.other)).status).toBe(404)
    expect((await act('nothing', 'approve', cookies.manager)).status).toBe(404)
  })
})

describe('a whole trade', () => {
  it('moves the shift when a coworker accepts and a manager approves, and the hours follow it', async () => {
    const date = freshDay()
    const shiftId = await publishedShift(staffId, date)
    const id = await offered(shiftId)
    expect(ids((await list(cookies.other)).available)).toContain(id)

    expect((await act(id, 'accept', cookies.other)).status).toBe(200)
    const waiting = (await list(cookies.manager)).waiting.find((entry) => entry.id === id)
    expect(waiting?.taker?.id).toBe(otherId)
    expect(waiting?.actions).toEqual(['approve', 'decline', 'cancel'])
    expect((await ownerOf(shiftId))?.person_id).toBe(staffId)

    const hoursOf = async (personId: string) => {
      const report = (await (await call(`/api/hours?date=${date}&person=${personId}`, { cookie: cookies.manager })).json()) as HoursReport
      return report.people.find((row) => row.personId === personId)?.shifts.some((entry) => entry.id === shiftId) ?? false
    }
    expect(await hoursOf(staffId)).toBe(true)
    expect(await hoursOf(otherId)).toBe(false)

    const approved = await act(id, 'approve', cookies.manager)
    expect(approved.status).toBe(200)
    expect(await stateOf(id)).toBe('approved')
    expect(await ownerOf(shiftId)).toEqual({ person_id: otherId, version: 2 })
    expect(await hoursOf(staffId)).toBe(false)
    expect(await hoursOf(otherId)).toBe(true)

    const mine = await list(cookies.staff)
    expect(mine.mine.find((entry) => entry.id === id)?.state).toBe('approved')
    const actions = await auditActions()
    expect(actions.slice(-2)).toEqual(['shift.updated', 'trade.approved'])
  })

  it('lets a staff member offer only a shift of their own', async () => {
    const managers = await publishedShift(managerId, freshDay())
    const response = await offer(managers, cookies.staff)
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('forbidden')
    expect((await offer('no-such-shift', cookies.staff)).status).toBe(404)
  })

  it('keeps one open offer per shift', async () => {
    const shiftId = await publishedShift(staffId, freshDay())
    await offered(shiftId)
    const again = await offer(shiftId)
    expect(again.status).toBe(409)
    expect(await errorCode(again)).toBe('already_offered')
  })

  it('refuses to offer a shift of a week that is not published', async () => {
    const date = freshDay()
    const shiftId = await publishedShift(staffId, date)
    await env.DB.prepare("UPDATE schedule_week SET state = 'draft' WHERE id = ?").bind(weekIdOf('loc-main', weekStartOf(date, 1))).run()
    expect(await errorCode(await offer(shiftId))).toBe('not_published')
  })

  it('refuses staff the approval, and a manager a trade they are part of', async () => {
    const shiftId = await publishedShift(managerId, freshDay())
    const id = await offered(shiftId, cookies.manager)
    expect((await act(id, 'accept', cookies.other)).status).toBe(200)
    expect((await act(id, 'approve', cookies.other)).status).toBe(403)
    expect((await act(id, 'approve', cookies.manager)).status).toBe(403)
    expect((await act(id, 'approve', cookies.owner)).status).toBe(200)
  })
})

describe('conflicts', () => {
  it('refuses to let someone take a shift that would double book them, with the reason', async () => {
    const date = freshDay()
    await publishedShift(otherId, date, 12 * 60, 20 * 60)
    const id = await offered(await publishedShift(staffId, date))
    const response = await act(id, 'accept', cookies.other)
    expect(response.status).toBe(409)
    const body = (await response.json()) as ApiError
    expect(body.error.code).toBe('conflicts')
    expect(body.error.message).toMatch(/already works/)
    expect(await stateOf(id)).toBe('offered')
  })

  it('shows an offer to anyone only to people free to work it', async () => {
    const date = freshDay()
    await env.DB.prepare("INSERT INTO time_off (id, person_id, first_day, last_day, state) VALUES (?, ?, ?, ?, 'approved')")
      .bind(crypto.randomUUID(), thirdId, date, date)
      .run()
    const shiftId = await publishedShift(staffId, date)
    const id = await offered(shiftId)
    expect(ids((await list(cookies.other)).available)).toContain(id)
    expect(ids((await list(cookies.third)).available)).not.toContain(id)
    expect(ids((await list(cookies.staff)).available)).not.toContain(id)

    const coworkers = (await (await call(`/api/trades/shifts/${shiftId}/coworkers`, { cookie: cookies.staff })).json()) as TradeCoworkersResponse
    expect(coworkers.coworkers.map((person) => person.id)).toContain(otherId)
    expect(coworkers.coworkers.map((person) => person.id)).not.toContain(thirdId)
    expect(coworkers.coworkers.map((person) => person.id)).not.toContain(staffId)
  })

  it('refuses to offer a shift by name to someone who is not free', async () => {
    const date = freshDay()
    await publishedShift(thirdId, date)
    const response = await offer(await publishedShift(staffId, date), cookies.staff, thirdId)
    expect(response.status).toBe(409)
    expect(await errorCode(response)).toBe('conflicts')
  })

  it('shows an offer made by name only to that coworker', async () => {
    const id = await offered(await publishedShift(staffId, freshDay()), cookies.staff, otherId)
    expect(ids((await list(cookies.other)).available)).toContain(id)
    expect(ids((await list(cookies.third)).available)).not.toContain(id)
    expect((await act(id, 'accept', cookies.third)).status).toBe(403)
  })

  it('shows the manager a conflict that arose after acceptance, and approves over it only when told to', async () => {
    const date = freshDay()
    const shiftId = await publishedShift(staffId, date)
    const id = await offered(shiftId)
    expect((await act(id, 'accept', cookies.other)).status).toBe(200)
    await publishedShift(otherId, date, 8 * 60, 12 * 60)

    expect((await list(cookies.manager)).waiting.find((entry) => entry.id === id)?.conflicts.map((conflict) => conflict.kind)).toEqual([
      'double_booking',
    ])
    const held = await act(id, 'approve', cookies.manager)
    expect(held.status).toBe(409)
    expect(await errorCode(held)).toBe('conflicts')
    expect(await stateOf(id)).toBe('accepted')
    expect((await ownerOf(shiftId))?.person_id).toBe(staffId)

    expect((await act(id, 'approve', cookies.manager, { override: true })).status).toBe(200)
    expect((await ownerOf(shiftId))?.person_id).toBe(otherId)
    const { results } = await env.DB.prepare("SELECT detail FROM audit_event WHERE action = 'shift.updated' AND entity_id = ?").bind(shiftId).all<{ detail: string }>()
    expect(JSON.parse(results[0]?.detail ?? '{}').overrode).toEqual(['double_booking'])
  })

  it('keeps a draft week out of every check staff can reach, and still holds the approval for it', async () => {
    const date = freshDay()
    const weekStart = weekStartOf(date, 1)
    const draftWeek = weekIdOf('loc-side', weekStart)
    const draftShiftId = crypto.randomUUID()
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO location (id, name, position) VALUES ('loc-side', 'Side Street', 1)"),
      env.DB.prepare("INSERT OR IGNORE INTO schedule_week (id, location_id, week_start, state) VALUES (?, 'loc-side', ?, 'draft')").bind(draftWeek, weekStart),
      env.DB.prepare('INSERT INTO shift (id, week_id, person_id, date, starts, ends) VALUES (?, ?, ?, ?, ?, ?)').bind(
        draftShiftId,
        draftWeek,
        otherId,
        date,
        12 * 60,
        20 * 60,
      ),
    ])
    const shiftId = await publishedShift(staffId, date)

    const coworkers = (await (await call(`/api/trades/shifts/${shiftId}/coworkers`, { cookie: cookies.staff })).json()) as TradeCoworkersResponse
    expect(coworkers.coworkers.map((person) => person.id)).toContain(otherId)

    const named = await offered(shiftId, cookies.staff, otherId)
    expect((await list(cookies.other)).available.find((entry) => entry.id === named)?.conflicts).toEqual([])
    expect((await act(named, 'cancel', cookies.staff)).status).toBe(200)

    const open = await offered(shiftId)
    expect(ids((await list(cookies.other)).available)).toContain(open)
    const accepted = await act(open, 'accept', cookies.other)
    const body = await accepted.text()
    expect(accepted.status, body).toBe(200)
    expect(body).not.toContain(draftShiftId)

    const held = await act(open, 'approve', cookies.manager)
    expect(held.status).toBe(409)
    expect(await errorCode(held)).toBe('conflicts')
  })
})

describe('declining and cancelling', () => {
  it('keeps the shift with its person when a manager declines, and both people see the answer', async () => {
    const shiftId = await publishedShift(staffId, freshDay())
    const id = await offered(shiftId)
    expect((await act(id, 'accept', cookies.other)).status).toBe(200)
    expect((await act(id, 'decline', cookies.manager, { note: 'We need you on the floor.' })).status).toBe(200)
    expect((await ownerOf(shiftId))?.person_id).toBe(staffId)
    for (const cookie of [cookies.staff, cookies.other]) {
      const entry = (await list(cookie)).mine.find((row) => row.id === id)
      expect(entry?.state).toBe('declined')
      expect(entry?.decisionNote).toBe('We need you on the floor.')
      expect(entry?.decidedByName).toBe('manager')
    }
  })

  it('takes a cancelled offer out of every list of open offers', async () => {
    const id = await offered(await publishedShift(staffId, freshDay()))
    expect((await act(id, 'cancel', cookies.other)).status).toBe(403)
    expect((await act(id, 'cancel', cookies.staff)).status).toBe(200)
    expect(ids((await list(cookies.other)).available)).not.toContain(id)
    expect((await list(cookies.manager)).waiting.map((entry) => entry.id)).not.toContain(id)
    expect((await act(id, 'accept', cookies.other)).status).toBe(409)
  })

  it('lets only the named coworker turn an offer down', async () => {
    const id = await offered(await publishedShift(staffId, freshDay()), cookies.staff, otherId)
    expect((await act(id, 'decline', cookies.third)).status).toBe(403)
    expect((await act(id, 'decline', cookies.other)).status).toBe(200)
    expect(await stateOf(id)).toBe('declined')
  })

  it('drops the trades of a shift a manager removes', async () => {
    const shiftId = await publishedShift(staffId, freshDay())
    const id = await offered(shiftId)
    expect((await call(`/api/schedule/shifts/${shiftId}?version=1`, { method: 'DELETE', cookie: cookies.manager })).status).toBe(200)
    expect(await stateOf(id)).toBeUndefined()
  })
})

describe('two people at once', () => {
  it('lets exactly one of two people take the same offer', async () => {
    const id = await offered(await publishedShift(staffId, freshDay()))
    const answers = await Promise.all([act(id, 'accept', cookies.other), act(id, 'accept', cookies.third)])
    expect(answers.map((response) => response.status).toSorted()).toEqual([200, 409])
    const taker = await env.DB.prepare('SELECT taker_id FROM trade WHERE id = ?').bind(id).first<{ taker_id: string }>()
    expect([otherId, thirdId]).toContain(taker?.taker_id)
  })

  it('moves the shift once when two managers approve at once', async () => {
    const shiftId = await publishedShift(staffId, freshDay())
    const id = await offered(shiftId)
    expect((await act(id, 'accept', cookies.other)).status).toBe(200)
    const answers = await Promise.all([act(id, 'approve', cookies.manager), act(id, 'approve', cookies.owner)])
    expect(answers.map((response) => response.status).toSorted()).toEqual([200, 409])
    expect(await ownerOf(shiftId)).toEqual({ person_id: otherId, version: 2 })
  })

  it('lands either an approval or a cancel that arrive together, never half of each', async () => {
    const shiftId = await publishedShift(staffId, freshDay())
    const id = await offered(shiftId)
    expect((await act(id, 'accept', cookies.other)).status).toBe(200)
    const answers = await Promise.all([act(id, 'approve', cookies.manager), act(id, 'cancel', cookies.staff)])
    expect(answers.map((response) => response.status).toSorted()).toEqual([200, 409])
    const state = await stateOf(id)
    expect(['approved', 'cancelled']).toContain(state)
    expect((await ownerOf(shiftId))?.person_id).toBe(state === 'approved' ? otherId : staffId)
  })
})

describe('a shift that changes under its trade', () => {
  it('ends a taken trade when a manager edits the shift, so approval cannot hand over hours nobody agreed to', async () => {
    const shiftId = await publishedShift(staffId, freshDay())
    const id = await offered(shiftId)
    expect((await act(id, 'accept', cookies.other)).status).toBe(200)
    await editShift(shiftId, { starts: 6 * 60, ends: 14 * 60 })

    expect((await list(cookies.manager)).waiting.map((entry) => entry.id)).not.toContain(id)
    for (const cookie of [cookies.staff, cookies.other]) {
      const entry = await mineOf(cookie, id)
      expect(entry?.state).toBe('changed')
      expect(entry?.actions).toEqual([])
    }

    const response = await act(id, 'approve', cookies.manager, { override: true })
    expect(response.status).toBe(409)
    expect(await errorCode(response)).toBe('stale')
    expect(await stateOf(id)).toBe('changed')
    expect(await ownerOf(shiftId)).toEqual({ person_id: staffId, version: 2 })
  })

  it('ends an offer whose shift is edited before anyone takes it', async () => {
    const shiftId = await publishedShift(staffId, freshDay())
    const id = await offered(shiftId)
    await editShift(shiftId, { ends: 20 * 60 })
    expect(ids((await list(cookies.other)).available)).not.toContain(id)

    const response = await act(id, 'accept', cookies.other)
    expect(response.status).toBe(409)
    expect(await errorCode(response)).toBe('stale')
    expect(await stateOf(id)).toBe('changed')
    expect((await mineOf(cookies.staff, id))?.state).toBe('changed')
  })

  it('lets the person offer the edited shift again at once', async () => {
    const shiftId = await publishedShift(staffId, freshDay())
    const first = await offered(shiftId)
    await editShift(shiftId, { ends: 18 * 60 })
    const second = await offered(shiftId)
    expect(await stateOf(first)).toBe('changed')
    expect((await act(second, 'accept', cookies.other)).status).toBe(200)
  })

  it('refuses the approval of a trade whose shift a manager gave to someone else', async () => {
    const shiftId = await publishedShift(staffId, freshDay())
    const id = await offered(shiftId)
    expect((await act(id, 'accept', cookies.other)).status).toBe(200)
    await editShift(shiftId, { personId: thirdId })
    const response = await act(id, 'approve', cookies.manager)
    expect(response.status).toBe(409)
    expect(await errorCode(response)).toBe('stale')
    expect((await ownerOf(shiftId))?.person_id).toBe(thirdId)
  })

  it('refuses to take or approve a trade on a week that was unpublished since', async () => {
    const date = freshDay()
    const takenId = await offered(await publishedShift(staffId, date))
    expect((await act(takenId, 'accept', cookies.other)).status).toBe(200)
    const openId = await offered(await publishedShift(staffId, date, 18 * 60, 22 * 60))
    await env.DB.prepare("UPDATE schedule_week SET state = 'draft' WHERE id = ?").bind(weekIdOf('loc-main', weekStartOf(date, 1))).run()

    for (const answer of [await act(openId, 'accept', cookies.third), await act(takenId, 'approve', cookies.manager)]) {
      expect(answer.status).toBe(409)
      expect(await errorCode(answer)).toBe('stale')
    }
    expect([await stateOf(openId), await stateOf(takenId)]).toEqual(['offered', 'accepted'])
  })

  it('ends trades of changed shifts on the scheduled tick', async () => {
    const shiftId = await publishedShift(staffId, freshDay())
    const id = await offered(shiftId)
    await editShift(shiftId, { starts: 10 * 60 })
    // A tick in the past, so it deletes no session this file still uses.
    await runCronJobs(env, zonedInstant(addDays(today, -10), 10 * 60, ZONE))
    expect(await stateOf(id)).toBe('changed')
    expect(await auditActions()).toContain('trade.shift_changed')
  })
})

describe('the navigation count', () => {
  it('reads without writing, even with an offer whose shift has started', async () => {
    const started = await seededTrade('offered', { to: null, date: addDays(today, -1) })
    const before = await rowCounts()
    for (const cookie of [cookies.other, cookies.manager, cookies.owner]) await countOf(cookie)
    expect(await rowCounts()).toEqual(before)
    expect(await stateOf(started.id)).toBe('offered')
  })

  it('treats an offer whose shift has started as over before the scheduled tick ends it', async () => {
    const counted = await countOf(cookies.other)
    const { id } = await seededTrade('offered', { to: null, date: addDays(today, -1) })
    expect(await countOf(cookies.other)).toBe(counted)
    expect(ids((await list(cookies.other)).available)).not.toContain(id)
    expect((await mineOf(cookies.staff, id))?.state).toBe('expired')
    expect(await stateOf(id)).toBe('offered')

    await offered(await publishedShift(staffId, freshDay()))
    expect(await countOf(cookies.other)).toBe(counted + 1)
  })

  it('agrees with the lists it counts', async () => {
    for (const cookie of [cookies.other, cookies.third, cookies.manager, cookies.owner]) {
      const { available, waiting } = await list(cookie)
      expect(await countOf(cookie)).toBe(available.length + waiting.filter((entry) => entry.actions.includes('approve')).length)
    }
  })
})

describe('expiry', () => {
  it('expires an offer once its shift has started, and it can no longer be taken', async () => {
    const { id } = await seededTrade('offered', { to: null, date: addDays(today, -1) })
    const response = await act(id, 'accept', cookies.other)
    expect(response.status).toBe(409)
    expect(await errorCode(response)).toBe('expired')
    expect(await stateOf(id)).toBe('expired')
  })

  it('expires open offers on the scheduled tick, and leaves later shifts alone', async () => {
    // A tick in the past, so it deletes no session this file still uses.
    const date = addDays(today, -4)
    const offeredOne = await seededTrade('offered', { to: null, date })
    const acceptedOne = await seededTrade('accepted', { to: null, taker: otherId, date: addDays(date, 1) })
    const later = await seededTrade('offered', { to: null, date: addDays(date, 2) })
    await runCronJobs(env, zonedInstant(addDays(date, 1), 10 * 60, ZONE))
    expect(await stateOf(offeredOne.id)).toBe('expired')
    expect(await stateOf(acceptedOne.id)).toBe('expired')
    expect(await stateOf(later.id)).toBe('offered')
    expect((await auditActions()).filter((action) => action === 'trade.expired').length).toBeGreaterThanOrEqual(2)
  })

  it('refuses to offer a shift that has started', async () => {
    const response = await offer(await publishedShift(staffId, addDays(today, -1)))
    expect(response.status).toBe(409)
    expect(await errorCode(response)).toBe('started')
  })
})

describe('who may do what', () => {
  const parties = (state: TradeState) => ({ state, fromPersonId: 's', fromRole: 'staff' as const, toPersonId: null, takerId: 't', takerRole: 'staff' as const })

  it('lets a manager decide between staff, and an owner any trade', () => {
    expect(canDecideTrade({ personId: 'm', role: 'manager' }, parties('accepted'))).toBe(true)
    expect(canDecideTrade({ personId: 'm', role: 'manager' }, { ...parties('accepted'), takerId: 'm2', takerRole: 'manager' })).toBe(false)
    expect(canDecideTrade({ personId: 'm', role: 'manager' }, { ...parties('accepted'), fromPersonId: 'm', fromRole: 'manager' })).toBe(false)
    expect(canDecideTrade({ personId: 'o', role: 'owner' }, { ...parties('accepted'), fromPersonId: 'o', fromRole: 'owner' })).toBe(true)
    expect(canDecideTrade({ personId: 'x', role: 'staff' }, parties('accepted'))).toBe(false)
  })

  it('never lets someone take their own offer', () => {
    expect(mayActOnTrade({ personId: 's', role: 'staff' }, parties('offered'), 'accept')).toBe(false)
    expect(mayActOnTrade({ personId: 'x', role: 'staff' }, parties('offered'), 'accept')).toBe(true)
  })
})
