import type { Page } from '@playwright/test'
import { FAKE_GOOGLE_URL } from '../playwright.config.ts'
import type { FakeEvent, State } from '../scripts/fake-google-app.ts'
import { demo } from '../scripts/fixtures/demo.ts'
import { zonedInstant } from '../src/shared/time.ts'
import { MAIN_STREET, PEOPLE, WEEK, dayOf, openWeek, seedWeek, type PersonKey } from './support/schedule.ts'
import { ZONE, runCron } from './support/tasks.ts'
import { APP_URL, expect, hasNoHorizontalScroll, resetDatabase, shellReady, sql, test } from './support/test.ts'

/** The business's own Google account, which owns every person's calendar. */
const ACCOUNT = 'shop-calendars@example.com'
const NINE_TO_FIVE = { starts: 9 * 60, ends: 17 * 60 }
/** The start of every event id the app gives a shift: its id's bytes in hex, then `v` and the calendar's id in hex. */
const eventIdPrefix = (shiftId: string) => `${Buffer.from(shiftId).toString('hex')}v`
/** The most Google calls one cron tick makes. */
const TICK_CALLS = 15
const emailOf = (person: PersonKey) => demo.people.find((entry) => entry.id === PEOPLE[person].id)?.email ?? ''

async function fake(path: string, body?: unknown): Promise<void> {
  const response = await fetch(`${FAKE_GOOGLE_URL}${path}`, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) })
  if (!response.ok) throw new Error(`The fake answered ${response.status} to ${path}`)
}

async function fakeState(): Promise<State> {
  return (await (await fetch(`${FAKE_GOOGLE_URL}/_state`)).json()) as State
}

/** The live events in the calendar shared with this address. */
async function eventsOf(email: string): Promise<FakeEvent[]> {
  const calendar = Object.values((await fakeState()).calendars).find((entry) => entry.acl[`user:${email}`])
  return calendar ? Object.values(calendar.events).filter((event) => event.status === 'confirmed') : []
}

const calendarRequests = async () => (await fakeState()).requests.filter((request) => request.path.startsWith('/calendar/') || request.path === '/token').length
const outbox = async () => Number((await sql('SELECT count(*) FROM sync_outbox'))[0]?.[0])
const held = async () => Number((await sql('SELECT count(*) FROM sync_outbox WHERE claim IS NOT NULL'))[0]?.[0])

async function enableCalendarModule() {
  await sql(`UPDATE business SET modules = json_insert(modules, '$[#]', 'calendar_sync') WHERE NOT EXISTS (
    SELECT 1 FROM json_each(business.modules) WHERE value = 'calendar_sync')`)
}

/** Waits for a request's own run to let go of its rows. */
async function untilNothingHeld() {
  await expect.poll(held, { timeout: 15_000 }).toBe(0)
}

/** Runs the cron until every change has reached the fake. */
async function syncAll() {
  for (let run = 0; run < 12; run += 1) {
    await untilNothingHeld()
    if ((await outbox()) === 0) return
    await runCron()
  }
  expect(await outbox(), 'changes still waiting after twelve runs').toBe(0)
}

/** Loads Settings afresh, so the calendar card shows what the Worker says now. */
async function openCalendarSettings(page: Page) {
  await page.goto('/settings')
  await page.reload()
  await shellReady(page)
  await page.locator('#calendar').scrollIntoViewIfNeeded()
}

/** The live events of one shift, in the calendar shared with this address. */
async function eventsOfShift(email: string, shiftId: string): Promise<FakeEvent[]> {
  return (await eventsOf(email)).filter((event) => event.id.startsWith(eventIdPrefix(shiftId)))
}

/** The owner connects the business's Google account through the fake's consent page. */
async function connect(page: Page) {
  await openCalendarSettings(page)
  const card = page.locator('#calendar')
  await card.getByRole('button', { name: 'Connect Google account' }).click()
  await page.getByRole('textbox', { name: 'Another email' }).fill(ACCOUNT)
  await page.getByRole('button', { name: 'Use this email' }).click()
  await expect(page).toHaveURL(/\/settings/)
  await expect(page.getByRole('region', { name: 'Notifications' }).getByText(/Google Calendar is connected/)).toBeVisible()
  await syncAll()
}

/** A request from the signed-in browser, with the app's own Origin as the page would send it. */
async function apiAs(page: Page, method: 'POST' | 'PUT' | 'DELETE', path: string, data?: unknown) {
  const response = await page.request.fetch(`${APP_URL}${path}`, { method, data, headers: { origin: APP_URL } })
  expect(response.ok(), `${method} ${path} answered ${response.status()}: ${await response.text()}`).toBe(true)
  return response
}

const shiftVersion = async (id: string) => Number((await sql(`SELECT version FROM shift WHERE id = '${id}'`))[0]?.[0])

test.describe('Google Calendar sync', () => {
  test.use({ startFrom: 'demo' })
  test.beforeEach(async () => {
    await fake('/_reset')
    await enableCalendarModule()
  })
  test.afterAll(async () => {
    await fake('/_reset')
    await resetDatabase('demo')
  })

  // Lane 1. With calendar not connected, a trade approves as before and nothing is queued.
  test('a trade approves as before with calendar not connected, and queues nothing', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await seedWeek(WEEK, 'published', [{ id: 'b6-trade-shift', person: 'teo', date: dayOf(1), ...NINE_TO_FIVE }])
    await sql(
      `INSERT INTO trade (id, shift_id, shift_version, from_person_id, taker_id, state) VALUES ('b6-trade', 'b6-trade-shift', 1, '${PEOPLE.teo.id}', '${PEOPLE.priya.id}', 'accepted')`,
    )
    await page.goto('/trades?view=waiting')
    await shellReady(page)
    await page.getByRole('button', { name: /^Approve/ }).click()
    await expect(page.getByRole('region', { name: 'Notifications' }).getByText('Approved. The shift is now Priya Lark.')).toBeVisible()
    expect((await sql("SELECT person_id FROM shift WHERE id = 'b6-trade-shift'"))[0]?.[0]).toBe(PEOPLE.priya.id)
    expect(await outbox()).toBe(0)
    expect(await calendarRequests()).toBe(0)
    await page.screenshot({ path: testInfo.outputPath('trade-regression.png') })
  })

  // Lane 2. Publishing a week puts one event per shift in each person's calendar.
  test('publishing a week sends one event per shift with its times and time zone', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await seedWeek(WEEK, 'draft', [
      { id: 'b6-pub-teo', person: 'teo', date: dayOf(0), ...NINE_TO_FIVE },
      { id: 'b6-pub-priya', person: 'priya', date: dayOf(2), starts: 22 * 60, ends: 6 * 60 },
    ])
    await connect(page)
    expect(await eventsOfShift(emailOf('teo'), 'b6-pub-teo')).toHaveLength(0)

    await openWeek(page)
    await page.getByRole('button', { name: 'Publish', exact: true }).click()
    await page.getByRole('dialog', { name: 'Publish this week?' }).getByRole('button', { name: 'Publish' }).click()
    await expect(page.getByText('Published', { exact: true })).toBeVisible()
    await syncAll()

    const teo = await eventsOfShift(emailOf('teo'), 'b6-pub-teo')
    expect(teo).toHaveLength(1)
    expect(teo[0]).toMatchObject({
      start: { dateTime: zonedInstant(dayOf(0), 9 * 60, ZONE).toISOString(), timeZone: ZONE },
      end: { dateTime: zonedInstant(dayOf(0), 17 * 60, ZONE).toISOString(), timeZone: ZONE },
    })
    const priya = await eventsOfShift(emailOf('priya'), 'b6-pub-priya')
    expect(priya).toHaveLength(1)
    expect(priya[0]?.end?.dateTime).toBe(zonedInstant(dayOf(3), 6 * 60, ZONE).toISOString())
    await page.screenshot({ path: testInfo.outputPath('sync-publish.png') })
  })

  // Lane 3. On a phone, each person's link state reads without sideways scrolling.
  test('the calendar settings read on a phone without horizontal scroll', async ({ page, isMobile }, testInfo) => {
    test.skip(!isMobile, 'phone lane')
    await connect(page)
    await openCalendarSettings(page)
    const card = page.locator('#calendar')
    const rows = card.getByRole('list', { name: 'Calendars by person' }).getByRole('listitem')
    await expect(rows.first()).toBeVisible()
    await expect(card.getByText('Linked').first()).toBeVisible()
    expect(await hasNoHorizontalScroll(page)).toBe(true)
    for (const name of ['Resync every calendar', 'Disconnect']) {
      const box = await card.getByRole('button', { name }).boundingBox()
      expect(box?.height ?? 0, name).toBeGreaterThanOrEqual(44)
    }
    await page.screenshot({ path: testInfo.outputPath('calendar-phone.png'), fullPage: true })

    // After a switch of account, the owner is told where the old calendars stayed, still without sideways scrolling.
    await sql(`UPDATE calendar_account SET left_behind = '["former-shop-calendars-account@example.com"]'`)
    await openCalendarSettings(page)
    const notice = card.getByText(/former-shop-calendars-account@example\.com were left in that Google account/)
    await expect(notice).toBeVisible()
    expect(await hasNoHorizontalScroll(page)).toBe(true)
    const done = card.getByRole('button', { name: 'I deleted them' })
    expect((await done.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
    await page.screenshot({ path: testInfo.outputPath('calendar-left-behind-phone.png'), fullPage: true })
    await done.click()
    await expect(notice).toHaveCount(0)
  })

  // Lane 4. Editing a synced shift changes its one event.
  test('editing a synced shift changes its event and makes no duplicate', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await seedWeek(WEEK, 'published', [{ id: 'b6-edit', person: 'teo', date: dayOf(1), ...NINE_TO_FIVE }])
    await connect(page)
    await apiAs(page, 'PUT', '/api/schedule/shifts/b6-edit', {
      personId: PEOPLE.teo.id,
      date: dayOf(1),
      starts: 11 * 60,
      ends: 15 * 60,
      version: await shiftVersion('b6-edit'),
      override: true,
    })
    await syncAll()
    const events = await eventsOfShift(emailOf('teo'), 'b6-edit')
    expect(events).toHaveLength(1)
    expect(events[0]?.start?.dateTime).toBe(zonedInstant(dayOf(1), 11 * 60, ZONE).toISOString())
    await openWeek(page)
    await page.screenshot({ path: testInfo.outputPath('sync-edit.png') })
  })

  // Lane 5. Deleting a synced shift removes its event.
  test('deleting a synced shift removes its event', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await seedWeek(WEEK, 'published', [{ id: 'b6-delete', person: 'teo', date: dayOf(2), ...NINE_TO_FIVE }])
    await connect(page)
    expect(await eventsOfShift(emailOf('teo'), 'b6-delete')).toHaveLength(1)
    await apiAs(page, 'DELETE', `/api/schedule/shifts/b6-delete?version=${await shiftVersion('b6-delete')}`)
    await syncAll()
    expect(await eventsOfShift(emailOf('teo'), 'b6-delete')).toHaveLength(0)
    await openWeek(page)
    await page.screenshot({ path: testInfo.outputPath('sync-delete.png') })
  })

  // Lane 6. Approving a trade moves the event from the giver to the taker.
  test('approving a trade moves the event from the giver to the taker', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await seedWeek(WEEK, 'published', [{ id: 'b6-trade-sync', person: 'teo', date: dayOf(3), ...NINE_TO_FIVE }])
    await sql(
      `INSERT INTO trade (id, shift_id, shift_version, from_person_id, taker_id, state) VALUES ('b6-trade-sync', 'b6-trade-sync', 1, '${PEOPLE.teo.id}', '${PEOPLE.priya.id}', 'accepted')`,
    )
    await connect(page)
    expect(await eventsOfShift(emailOf('teo'), 'b6-trade-sync')).toHaveLength(1)
    await page.goto('/trades?view=waiting')
    await shellReady(page)
    await page.getByRole('button', { name: /^Approve/ }).click()
    await expect(page.getByRole('region', { name: 'Notifications' }).getByText('Approved. The shift is now Priya Lark.')).toBeVisible()
    await syncAll()
    expect(await eventsOfShift(emailOf('teo'), 'b6-trade-sync')).toHaveLength(0)
    expect(await eventsOfShift(emailOf('priya'), 'b6-trade-sync')).toHaveLength(1)
    await page.screenshot({ path: testInfo.outputPath('sync-trade.png') })
  })

  // Lane 7. Google fails with 500 for a minute, then recovers: every change arrives exactly once.
  test('changes made while Google fails arrive exactly once after it recovers', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await seedWeek(WEEK, 'published', [
      { id: 'b6-retry-a', person: 'teo', date: dayOf(0), ...NINE_TO_FIVE },
      { id: 'b6-retry-b', person: 'priya', date: dayOf(1), ...NINE_TO_FIVE },
    ])
    await connect(page)
    await fake('/_fail', { status: 500, path: '/calendar/', forMs: 60_000 })
    await apiAs(page, 'PUT', '/api/schedule/shifts/b6-retry-a', {
      personId: PEOPLE.teo.id,
      date: dayOf(0),
      starts: 8 * 60,
      ends: 12 * 60,
      version: await shiftVersion('b6-retry-a'),
      override: true,
    })
    await apiAs(page, 'POST', '/api/schedule/shifts', { locationId: MAIN_STREET, personId: PEOPLE.jonah.id, date: dayOf(2), starts: 10 * 60, ends: 14 * 60, override: true })
    await untilNothingHeld()
    await runCron()
    await untilNothingHeld()
    expect(await outbox()).toBe(2)
    expect(Number((await sql('SELECT min(attempts) FROM sync_outbox'))[0]?.[0])).toBeGreaterThan(0)

    await fake('/_recover')
    // A tick after the retry time.
    await runCron(new Date(Date.now() + 5 * 60_000))
    await syncAll()
    const teo = await eventsOfShift(emailOf('teo'), 'b6-retry-a')
    expect(teo).toHaveLength(1)
    expect(teo[0]?.start?.dateTime).toBe(zonedInstant(dayOf(0), 8 * 60, ZONE).toISOString())
    expect(await eventsOfShift(emailOf('priya'), 'b6-retry-b')).toHaveLength(1)
    const jonahShift = String((await sql(`SELECT id FROM shift WHERE person_id = '${PEOPLE.jonah.id}' AND date = '${dayOf(2)}'`))[0]?.[0])
    expect(await eventsOfShift(emailOf('jonah'), jonahShift)).toHaveLength(1)
    await openCalendarSettings(page)
    await expect(page.locator('#calendar').getByText('Every calendar is up to date.')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('sync-retry.png') })
  })

  // Lane 8. 120 shifts published at once: no one-minute tick makes more than 15 Google calls, and they all arrive within twelve ticks.
  test('a week of 120 shifts reaches Google in one-minute ticks of at most 15 calls each', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    const people: PersonKey[] = ['rowan', 'imani', 'teo', 'priya', 'jonah']
    await seedWeek(
      WEEK,
      'draft',
      Array.from({ length: 120 }, (_, index) => ({
        id: `b6-bulk-${index}`,
        person: people[index % people.length] as PersonKey,
        date: dayOf(index % 7),
        starts: (index % 23) * 60,
        ends: (index % 23) * 60 + 30,
      })),
    )
    await connect(page)
    await apiAs(page, 'POST', '/api/schedule/weeks/publish', { locationId: MAIN_STREET, weekStart: WEEK })
    await untilNothingHeld()

    const perRun: number[] = []
    for (let run = 0; run < 12 && (await outbox()) > 0; run += 1) {
      const before = await calendarRequests()
      await runCron()
      await untilNothingHeld()
      perRun.push((await calendarRequests()) - before)
    }
    expect(Math.max(...perRun)).toBeLessThanOrEqual(TICK_CALLS)
    expect(await outbox()).toBe(0)
    const state = await fakeState()
    const bulk = Array.from({ length: 120 }, (_, index) => eventIdPrefix(`b6-bulk-${index}`))
    const live = Object.values(state.calendars).flatMap((calendar) =>
      Object.values(calendar.events).filter((event) => event.status === 'confirmed' && bulk.some((prefix) => event.id.startsWith(prefix))),
    )
    expect(live).toHaveLength(120)
    await openCalendarSettings(page)
    await page.screenshot({ path: testInfo.outputPath('sync-batch.png') })
  })

  // Lane 9. A revoked token asks the owner to reconnect and keeps every change.
  test('a revoked token shows a reconnect prompt and keeps the changes', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await seedWeek(WEEK, 'published', [{ id: 'b6-revoked', person: 'teo', date: dayOf(4), ...NINE_TO_FIVE }])
    await connect(page)
    await fake('/_revoke')
    await fake('/_expire')
    await apiAs(page, 'PUT', '/api/schedule/shifts/b6-revoked', {
      personId: PEOPLE.teo.id,
      date: dayOf(4),
      starts: 7 * 60,
      ends: 11 * 60,
      version: await shiftVersion('b6-revoked'),
      override: true,
    })
    await untilNothingHeld()
    await runCron()
    await untilNothingHeld()
    expect(await outbox()).toBe(1)

    await openCalendarSettings(page)
    const card = page.locator('#calendar')
    await expect(card.getByText(/Google stopped accepting the app’s access/)).toBeVisible()
    await expect(card.getByRole('button', { name: 'Reconnect Google account' })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('sync-revoked.png') })
  })

  // Lane 10. Someone invited after connecting gets a calendar shared with them as a reader.
  test('a person invited after connecting gets a calendar shared read-only with them', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await connect(page)
    await apiAs(page, 'POST', '/api/people', { email: 'new-starter@example.com', displayName: 'Noor Avery', role: 'staff' })
    await syncAll()
    const calendar = Object.values((await fakeState()).calendars).find((entry) => entry.acl['user:new-starter@example.com'])
    expect(calendar?.owner).toBe(ACCOUNT)
    expect(calendar?.acl['user:new-starter@example.com']).toEqual({ role: 'reader', scope: { type: 'user', value: 'new-starter@example.com' } })
    await openCalendarSettings(page)
    await expect(page.locator('#calendar').getByRole('listitem').filter({ hasText: 'Noor Avery' }).getByText('Linked')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('sync-new-person.png') })
  })

  // Lane 11. With sync switched off, the owner can still disconnect the Google account it left connected.
  test('an owner who switched sync off can still disconnect Google from Settings', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await connect(page)
    await openCalendarSettings(page)
    await page.getByRole('switch', { name: 'Google Calendar sync' }).uncheck()
    await expect(page.getByRole('switch', { name: 'Google Calendar sync' })).not.toBeChecked()

    await openCalendarSettings(page)
    const card = page.locator('#calendar')
    await expect(card.getByText(`Calendar sync is off, but ${ACCOUNT} is still connected.`)).toBeVisible()
    await expect(card.getByRole('button', { name: 'Resync every calendar' })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('sync-off-still-connected.png') })

    await card.getByRole('button', { name: 'Disconnect' }).click()
    await page.getByRole('dialog', { name: 'Disconnect Google Calendar?' }).getByRole('button', { name: 'Disconnect' }).click()
    await expect(page.getByRole('region', { name: 'Notifications' }).getByText('Google Calendar is disconnected.')).toBeVisible()
    await expect(card).toHaveCount(0)
    expect(Object.values((await fakeState()).grants).every((grant) => grant.revoked)).toBe(true)
  })
})
