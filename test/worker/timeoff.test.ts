import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { AvailabilityResponse, MyTimeOffResponse, TeamTimeOffResponse, TimeOffSaved } from '../../src/shared/api.ts'
import { canCancelTimeOff, canDecideTimeOff, TIME_OFF_STATES, type TimeOffState } from '../../src/shared/domain.ts'
import { addDays, todayIn, weekStartOf } from '../../src/shared/time.ts'
import { nextTimeOffState, type TimeOffEvent } from '../../src/worker/schedule/timeoff.ts'
import { addPerson, auditActions, call, cookieFor, errorCode, migrate, seedBusiness, signIn } from './support.ts'

const EVENTS: TimeOffEvent[] = ['approve', 'decline', 'cancel']

/** Every state against every event. Anything not listed here is illegal. */
const LEGAL: Partial<Record<TimeOffState, Partial<Record<TimeOffEvent, TimeOffState>>>> = {
  requested: { approve: 'approved', decline: 'declined', cancel: 'cancelled' },
  approved: { cancel: 'cancelled' },
}
const PAIRS = TIME_OFF_STATES.flatMap((state) => EVENTS.map((event) => ({ state, event, next: LEGAL[state]?.[event] ?? null })))

let owner: string | undefined
let manager: string | undefined
let staff: string | undefined
let other: string | undefined
const staffId = 'per-staff@example.com'
const managerId = 'per-manager@example.com'
const ownerId = 'per-owner@example.com'
const otherId = 'per-other@example.com'
const today = todayIn('America/Chicago')
const day = (offset: number) => addDays(today, offset)

const post = (path: string, body: unknown, cookie: string | undefined) => call(path, { method: 'POST', cookie, body })
const request = (firstDay: string, lastDay: string, cookie = staff, note?: string) => post('/api/timeoff', { firstDay, lastDay, note }, cookie)
const stateOf = async (id: string) => (await env.DB.prepare('SELECT state FROM time_off WHERE id = ?').bind(id).first<{ state: string }>())?.state

async function seeded(state: TimeOffState, personId = staffId, firstDay = '2040-01-01', lastDay = '2040-01-02'): Promise<string> {
  const id = crypto.randomUUID()
  await env.DB.prepare('INSERT INTO time_off (id, person_id, first_day, last_day, state) VALUES (?, ?, ?, ?, ?)').bind(id, personId, firstDay, lastDay, state).run()
  return id
}

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  owner = await cookieFor('owner')
  manager = await cookieFor('manager')
  staff = await cookieFor('staff')
  await addPerson('other@example.com', 'staff')
  other = (await signIn('other@example.com')).cookie ?? undefined
  await env.DB.prepare("INSERT INTO location (id, name, position) VALUES ('loc-main', 'Main Street', 0)").run()
})

describe('nextTimeOffState', () => {
  it.each(PAIRS)('$state, $event: $next', ({ state, event, next }) => {
    expect(nextTimeOffState(state, event)).toBe(next)
  })
})

describe('each transition through the API', () => {
  it.each(PAIRS)('$state, $event: $next', async ({ state, event, next }) => {
    const id = await seeded(state)
    const response = await post(`/api/timeoff/${id}/${event}`, {}, owner)
    if (next) {
      expect(response.status).toBe(200)
      expect(((await response.json()) as TimeOffSaved).request.state).toBe(next)
    } else {
      expect(response.status).toBe(409)
      expect(await errorCode(response)).toBe('not_allowed')
    }
    expect(await stateOf(id)).toBe(next ?? state)
  })

  it('records each change once', async () => {
    const actions = await auditActions()
    for (const [action, times] of [['time_off.approved', 1], ['time_off.declined', 1], ['time_off.cancelled', 2]] as const) {
      expect(actions.filter((entry) => entry === action), action).toHaveLength(times)
    }
  })

  it('answers 404 for a request that does not exist', async () => {
    expect((await post('/api/timeoff/nothing/approve', {}, owner)).status).toBe(404)
  })
})

describe('who may answer a request', () => {
  it('follows one rule: a manager answers for staff, an owner for anyone', () => {
    const who = (personId: string, role: 'staff' | 'manager' | 'owner') => ({ personId, role })
    expect(canDecideTimeOff(who('m', 'manager'), who('s', 'staff'))).toBe(true)
    expect(canDecideTimeOff(who('m', 'manager'), who('m', 'manager'))).toBe(false)
    expect(canDecideTimeOff(who('m', 'manager'), who('m2', 'manager'))).toBe(false)
    expect(canDecideTimeOff(who('m', 'manager'), who('o', 'owner'))).toBe(false)
    expect(canDecideTimeOff(who('o', 'owner'), who('o', 'owner'))).toBe(true)
    expect(canDecideTimeOff(who('s', 'staff'), who('s', 'staff'))).toBe(false)
  })

  it('staff cannot approve or decline, their own request or anyone else\'s', async () => {
    const own = await seeded('requested')
    const theirs = await seeded('requested', otherId)
    for (const id of [own, theirs]) {
      for (const event of ['approve', 'decline']) {
        const response = await post(`/api/timeoff/${id}/${event}`, {}, staff)
        expect(response.status, `${event} ${id}`).toBe(403)
        expect(await stateOf(id)).toBe('requested')
      }
    }
  })

  it('a manager cannot answer their own request or another manager\'s, and an owner can answer both and their own', async () => {
    const own = await seeded('requested', managerId)
    const response = await post(`/api/timeoff/${own}/approve`, {}, manager)
    expect(response.status).toBe(403)
    expect(await stateOf(own)).toBe('requested')
    expect((await post(`/api/timeoff/${own}/approve`, {}, owner)).status).toBe(200)

    const ownersOwn = await seeded('requested', ownerId)
    expect((await post(`/api/timeoff/${ownersOwn}/decline`, { note: 'Busy week' }, manager)).status).toBe(403)
    expect((await post(`/api/timeoff/${ownersOwn}/approve`, {}, owner)).status).toBe(200)
  })

  it('the requester may cancel, a manager may cancel for staff, and another staff member may not', async () => {
    const pending = await seeded('requested')
    expect((await post(`/api/timeoff/${pending}/cancel`, undefined, other)).status).toBe(403)
    expect(await stateOf(pending)).toBe('requested')
    expect((await post(`/api/timeoff/${pending}/cancel`, undefined, staff)).status).toBe(200)

    const approved = await seeded('approved')
    expect((await post(`/api/timeoff/${approved}/cancel`, undefined, staff)).status).toBe(200)
    expect(await stateOf(approved)).toBe('cancelled')

    const revoked = await seeded('approved')
    expect((await post(`/api/timeoff/${revoked}/cancel`, undefined, manager)).status).toBe(200)
  })

  it('offers Cancel on the page by the same rule the Worker applies', () => {
    const staffer = { personId: 's', role: 'staff' as const }
    const ask = (state: TimeOffState, lastDay: string) => ({ personId: 's', role: 'staff' as const, state, lastDay })
    expect(canCancelTimeOff(staffer, ask('approved', day(-1)), today)).toBe(false)
    expect(canCancelTimeOff(staffer, ask('approved', today), today)).toBe(true)
    expect(canCancelTimeOff(staffer, ask('requested', day(-1)), today)).toBe(true)
    expect(canCancelTimeOff({ personId: 'm', role: 'manager' }, ask('approved', day(-1)), today)).toBe(true)
    expect(canCancelTimeOff({ personId: 'o', role: 'owner' }, { ...ask('approved', day(-1)), personId: 'o', role: 'owner' }, today)).toBe(true)
  })

  it('the requester may not cancel approved days that have all passed, and whoever could answer still may', async () => {
    const past = await seeded('approved', staffId, day(-3), day(-1))
    const refusedCancel = await post(`/api/timeoff/${past}/cancel`, undefined, staff)
    expect(refusedCancel.status).toBe(403)
    expect(await errorCode(refusedCancel)).toBe('forbidden')
    expect(await stateOf(past)).toBe('approved')
    expect((await post(`/api/timeoff/${past}/cancel`, undefined, manager)).status).toBe(200)

    const endsToday = await seeded('approved', staffId, day(-2), day(0))
    expect((await post(`/api/timeoff/${endsToday}/cancel`, undefined, staff)).status, 'a day not yet passed').toBe(200)
    const unanswered = await seeded('requested', staffId, day(-3), day(-1))
    expect((await post(`/api/timeoff/${unanswered}/cancel`, undefined, staff)).status, 'a request never approved').toBe(200)
    const ownersOwn = await seeded('approved', ownerId, day(-3), day(-1))
    expect((await post(`/api/timeoff/${ownersOwn}/cancel`, undefined, owner)).status, 'an owner decides their own').toBe(200)
  })
})

describe('asking for time off', () => {
  it('lists as requested for the person and as pending for a manager, with the shifts it overlaps', async () => {
    const weekStart = weekStartOf(day(14), 1)
    const shiftDay = addDays(weekStart, 2)
    const shift = { locationId: 'loc-main', personId: otherId, date: shiftDay, starts: 540, ends: 1020 }
    expect((await post('/api/schedule/shifts', shift, manager)).status).toBe(201)

    const response = await request(addDays(weekStart, 1), addDays(weekStart, 3), other, ' Family visit ')
    expect(response.status).toBe(201)
    const saved = (await response.json()) as TimeOffSaved
    expect(saved.request).toMatchObject({ personId: otherId, firstDay: addDays(weekStart, 1), lastDay: addDays(weekStart, 3), note: 'Family visit', state: 'requested' })
    expect(saved.affectedShifts, 'the week is a draft, which staff cannot see').toEqual([])

    const mine: MyTimeOffResponse = await (await call('/api/timeoff/mine', { cookie: other })).json()
    expect(mine.today).toBe(today)
    expect(mine.requests.map((entry) => entry.id)).toContain(saved.request.id)

    const team: TeamTimeOffResponse = await (await call('/api/timeoff/team', { cookie: manager })).json()
    const pending = team.pending.find((entry) => entry.id === saved.request.id)
    expect(pending).toMatchObject({ personName: 'other', canDecide: true })
    expect(pending?.affectedShifts).toEqual([{ id: expect.any(String), date: shiftDay, starts: 540, ends: 1020, locationName: 'Main Street', published: false }])

    await post('/api/schedule/weeks/publish', { locationId: 'loc-main', weekStart }, manager)
    const approved = await post(`/api/timeoff/${saved.request.id}/approve`, {}, manager)
    expect(approved.status).toBe(200)
    const answer = (await approved.json()) as TimeOffSaved
    expect(answer.request).toMatchObject({ state: 'approved', decidedByName: 'manager' })
    expect(answer.affectedShifts).toMatchObject([{ date: shiftDay, published: true }])

    const after: TeamTimeOffResponse = await (await call('/api/timeoff/team', { cookie: manager })).json()
    expect(after.pending.map((entry) => entry.id)).not.toContain(saved.request.id)
    expect(after.upcoming.map((entry) => entry.id)).toContain(saved.request.id)

    const week = await (await call(`/api/schedule/week?location=loc-main&date=${weekStart}`, { cookie: manager })).json()
    expect(week).toMatchObject({ conflicts: [{ kind: 'time_off', timeOffId: saved.request.id }], timeOff: [{ id: saved.request.id }] })

    expect((await post(`/api/timeoff/${saved.request.id}/cancel`, undefined, other)).status).toBe(200)
    const cleared = await (await call(`/api/schedule/week?location=loc-main&date=${weekStart}`, { cookie: manager })).json()
    expect(cleared).toMatchObject({ conflicts: [], timeOff: [] })
  })

  it('shows the requester a decline with its note', async () => {
    const response = await request(day(40), day(41), other)
    const { request: asked } = (await response.json()) as TimeOffSaved
    const declined = await post(`/api/timeoff/${asked.id}/decline`, { note: ' We are short that week ' }, manager)
    expect(declined.status).toBe(200)
    const mine: MyTimeOffResponse = await (await call('/api/timeoff/mine', { cookie: other })).json()
    expect(mine.requests.find((entry) => entry.id === asked.id)).toMatchObject({
      state: 'declined',
      decisionNote: 'We are short that week',
      decidedByName: 'manager',
    })
  })

  it('refuses days in the wrong order, days that have passed, a range that is too long, and a missing date', async () => {
    const check = async (firstDay: unknown, lastDay: unknown, field: string) => {
      const response = await post('/api/timeoff', { firstDay, lastDay }, staff)
      expect(response.status, `${firstDay} to ${lastDay}`).toBe(400)
      expect(((await response.json()) as { error: { fields: Record<string, string> } }).error.fields).toHaveProperty(field)
    }
    await check(day(10), day(9), 'lastDay')
    await check(day(-3), day(-1), 'lastDay')
    await check(day(10), day(100), 'lastDay')
    await check('soon', day(10), 'firstDay')
    await check(day(10), undefined, 'lastDay')
    expect((await request(day(-1), day(0))).status, 'a range that ends today').toBe(201)
  })

  it('refuses days that overlap a request of the same person that is pending or approved', async () => {
    expect((await request(day(60), day(62))).status).toBe(201)
    const again = await request(day(62), day(64))
    expect(again.status).toBe(409)
    expect(await errorCode(again)).toBe('overlap')
    expect((await request(day(63), day(64))).status).toBe(201)
    expect((await request(day(60), day(62), other)).status, 'someone else may ask for the same days').toBe(201)

    const both = await Promise.all([request(day(70), day(71)), request(day(70), day(71))])
    expect(both.map((response) => response.status).toSorted(), 'two taps on Send').toEqual([201, 409])
  })

  it('allows the same days again after a decline or a cancel', async () => {
    const { request: first } = (await (await request(day(80), day(81))).json()) as TimeOffSaved
    await post(`/api/timeoff/${first.id}/cancel`, undefined, staff)
    expect((await request(day(80), day(81))).status).toBe(201)
  })

  it('is closed to a signed-out visitor and the team list to staff', async () => {
    expect((await call('/api/timeoff/mine')).status).toBe(401)
    expect((await call('/api/timeoff/team', { cookie: staff })).status).toBe(403)
  })
})

describe('availability', () => {
  const put = (personId: string, days: unknown, cookie: string | undefined) => call(`/api/availability/${personId}`, { method: 'PUT', cookie, body: { days } })
  const get = async (personId: string, cookie: string | undefined): Promise<AvailabilityResponse> => (await call(`/api/availability/${personId}`, { cookie })).json()

  it('starts as available every day', async () => {
    expect(await get(staffId, staff)).toEqual({ personId: staffId, days: [] })
  })

  it('stores a person\'s own week, and only the days that differ from all day', async () => {
    const saved = await put(
      staffId,
      [
        { weekday: 1, kind: 'unavailable' },
        { weekday: 2, kind: 'available' },
        { weekday: 5, kind: 'window', starts: 1020, ends: 120 },
        { weekday: 3, kind: 'unavailable', starts: 60, ends: 120 },
      ],
      staff,
    )
    expect(saved.status).toBe(200)
    expect((await get(staffId, staff)).days).toEqual([
      { weekday: 1, kind: 'unavailable', starts: null, ends: null },
      { weekday: 3, kind: 'unavailable', starts: null, ends: null },
      { weekday: 5, kind: 'window', starts: 1020, ends: 120 },
    ])
    expect((await put(staffId, [{ weekday: 0, kind: 'unavailable' }], staff)).status).toBe(200)
    expect((await get(staffId, staff)).days, 'a save replaces the whole week').toEqual([{ weekday: 0, kind: 'unavailable', starts: null, ends: null }])
    expect(await auditActions()).toContain('availability.updated')
  })

  it('refuses a window with no times or no length, a weekday listed twice and an unknown weekday', async () => {
    for (const days of [
      [{ weekday: 1, kind: 'window' }],
      [{ weekday: 1, kind: 'window', starts: 600, ends: 600 }],
      [{ weekday: 1, kind: 'unavailable' }, { weekday: 1, kind: 'available' }],
      [{ weekday: 7, kind: 'unavailable' }],
      [{ weekday: 1, kind: 'sometimes' }],
    ]) {
      expect((await put(staffId, days, staff)).status, JSON.stringify(days)).toBe(400)
    }
    expect((await get(staffId, staff)).days).toHaveLength(1)
  })

  it('lets a manager read and change anyone\'s, and keeps staff to their own', async () => {
    expect((await call(`/api/availability/${otherId}`, { cookie: staff })).status).toBe(403)
    expect((await put(otherId, [{ weekday: 1, kind: 'unavailable' }], staff)).status).toBe(403)
    expect((await get(otherId, manager)).days).toEqual([])

    expect((await put(otherId, [{ weekday: 6, kind: 'unavailable' }], manager)).status).toBe(200)
    expect((await get(otherId, other)).days).toEqual([{ weekday: 6, kind: 'unavailable', starts: null, ends: null }])
    expect((await call('/api/availability/nobody', { cookie: manager })).status).toBe(404)
    expect((await put('nobody', [], manager)).status).toBe(404)
  })
})
