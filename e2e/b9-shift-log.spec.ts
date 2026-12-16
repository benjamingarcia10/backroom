import type { Page } from '@playwright/test'
import { addDays, formatTime, zonedParts } from '../src/shared/time.ts'
import { MAIN_STREET, PEOPLE, type PersonKey } from './support/schedule.ts'
import { clearToday, scheduleToday, TODAY, ZONE } from './support/tasks.ts'
import { APP_URL, expect, hasNoHorizontalScroll, resetDatabase, shellReady, signInAs, signOut, sql, test } from './support/test.ts'

const CUSTOMERS = 'log-demo-customers'
const DELIVERIES = 'log-demo-deliveries'
const OPENING_STEPS = 6

const shiftLog = (page: Page) => page.getByRole('region', { name: 'Shift log' })
const customersNotSaved = (page: Page) =>
  shiftLog(page).getByTestId('log-typed').filter({ has: page.getByRole('textbox', { name: 'Customers served' }) }).getByTestId('log-save-state')
const clock = (instant: Date) => formatTime(zonedParts(instant, ZONE).minutes)

async function logged(person: PersonKey, fieldId: string, value: unknown, date = TODAY) {
  await sql(
    `INSERT INTO log_entry (id, field_id, date, person_id, location_id, value, updated_by)
     VALUES ('e2e-${person}-${fieldId}-${date}', '${fieldId}', '${date}', '${PEOPLE[person].id}', '${MAIN_STREET}', '${JSON.stringify(value)}', '${PEOPLE[person].id}')`,
  )
}

async function rowWrites() {
  const [[entries, audits]] = (await sql('SELECT (SELECT count(*) FROM log_entry), (SELECT count(*) FROM audit_event)')) as [[number, number]]
  return { entries, audits }
}

test.describe('the shift log for staff on shift', () => {
  test.use({ startFrom: 'demo', viewer: 'staff' })
  test.afterAll(() => resetDatabase('demo'))

  // Lane 1.
  test('ticking the opening checklist on Today works as it did before the log, and opening Today writes nothing', async ({ page }, testInfo) => {
    await sql(`UPDATE checklist_template SET weekdays = CASE location_id WHEN '${MAIN_STREET}' THEN 127 ELSE 0 END`)
    await scheduleToday('teo', 0, 1439)
    await page.goto('/')
    await shellReady(page)
    await expect(shiftLog(page)).toBeVisible()
    const before = await rowWrites()
    await page.reload()
    await expect(shiftLog(page).getByLabel('Customers served')).toBeVisible()
    expect(await rowWrites(), 'opening Today twice writes no row').toEqual(before)

    const opening = page.getByRole('region', { name: 'Opening checklist' })
    const steps = await opening.getByRole('checkbox').all()
    expect(steps).toHaveLength(OPENING_STEPS)
    for (const step of steps) {
      await step.click()
      await expect(step).toBeChecked({ timeout: 250 })
    }
    await expect(opening.getByText('All done')).toBeVisible()
    await expect(opening.getByText('Teo Marsh at', { exact: false })).toHaveCount(OPENING_STEPS, { timeout: 10_000 })
    await page.screenshot({ path: testInfo.outputPath('tick-regression.png'), fullPage: true })
    expect(await sql(`SELECT count(*) FROM checklist_run_item WHERE done_by = '${PEOPLE.teo.id}' AND run_id = 'chk-demo-main-opening_${TODAY}'`)).toEqual([[OPENING_STEPS]])
  })

  // Lane 3.
  test('five taps on a times field list five times in order on the business clock', async ({ page, isMobile }, testInfo) => {
    test.skip(!isMobile, 'phone lane')
    await scheduleToday('teo', 0, 1439)
    // A tap must fall on its entry's day, so just after the business's midnight the taps are seconds apart.
    const minutesToday = zonedParts(new Date(), ZONE).minutes
    if (minutesToday === 0) await new Promise((done) => setTimeout(done, 61_000))
    const unit = minutesToday > 50 ? 60_000 : 1_000
    const now = Date.now()
    const taps = [50, 41, 33, 20, 7].map((ago) => new Date(now - ago * unit))
    await page.clock.install({ time: taps[0] })
    await page.goto('/')
    await shellReady(page)
    const add = shiftLog(page).getByRole('button', { name: 'Add the time now to Deliveries arrived' })
    const box = await add.boundingBox()
    expect(box?.height, 'the tap target is at least 44 px').toBeGreaterThanOrEqual(44)

    for (const [index, at] of taps.entries()) {
      await page.clock.setSystemTime(at)
      await add.click()
      await expect(shiftLog(page).getByRole('list', { name: 'Deliveries arrived' }).getByRole('listitem')).toHaveCount(index + 1)
    }
    const times = shiftLog(page).getByRole('list', { name: 'Deliveries arrived' }).locator('time')
    await expect(times).toHaveText(taps.map(clock))
    await expect(shiftLog(page).getByTestId('log-status')).toContainText('Added')
    expect(await hasNoHorizontalScroll(page)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('timestamps-phone.png'), fullPage: true })

    const [[stored]] = (await sql(`SELECT value FROM log_entry WHERE field_id = '${DELIVERIES}' AND person_id = '${PEOPLE.teo.id}' AND date = '${TODAY}'`)) as [[string]]
    expect((JSON.parse(stored) as string[]).map((iso) => clock(new Date(iso)))).toEqual(taps.map(clock))
  })

  // Lane 4.
  test('text in a number field is refused with a message beside the field', async ({ page }, testInfo) => {
    await scheduleToday('teo', 0, 1439)
    await page.goto('/')
    await shellReady(page)
    const count = shiftLog(page).getByLabel('Customers served')
    await count.fill('about forty')
    await count.press('Tab')
    await expect(count).toHaveAttribute('aria-invalid', 'true')
    await expect(count).toHaveAccessibleDescription(/Enter a number, such as 12 or 4\.5\./)
    await page.screenshot({ path: testInfo.outputPath('number-invalid.png'), fullPage: true })
    expect(await sql(`SELECT count(*) FROM log_entry WHERE field_id = '${CUSTOMERS}' AND date = '${TODAY}'`)).toEqual([[0]])

    await count.fill('42')
    await count.press('Enter')
    await expect(count).not.toHaveAttribute('aria-invalid', 'true')
    await expect(shiftLog(page).getByTestId('log-status')).toHaveText('Saved Customers served.')
    expect(await sql(`SELECT value FROM log_entry WHERE field_id = '${CUSTOMERS}' AND date = '${TODAY}'`)).toEqual([['42']])
  })

  // Lane 10.
  test('staff writing another person’s entry through the API are refused with 403', async ({ page }, testInfo) => {
    await scheduleToday('teo', 0, 1439)
    await logged('priya', CUSTOMERS, 55)
    await page.goto('/')
    await shellReady(page)
    const response = await page.request.put(`${APP_URL}/api/log/entries`, {
      headers: { origin: APP_URL },
      data: { fieldId: CUSTOMERS, locationId: MAIN_STREET, date: TODAY, personId: PEOPLE.priya.id, value: 1 },
    })
    expect(response.status()).toBe(403)
    const body = (await response.json()) as { error: { code: string; message: string } }
    expect(body.error.code).toBe('not_yours')
    await page.goto('about:blank')
    await page.setContent(`<pre style="font: 16px monospace; padding: 16px">PUT /api/log/entries as ${PEOPLE.teo.name}\n${response.status()} ${JSON.stringify(body, null, 2)}</pre>`)
    await page.screenshot({ path: testInfo.outputPath('log-forbidden.png') })
    expect(await sql(`SELECT value FROM log_entry WHERE field_id = '${CUSTOMERS}' AND person_id = '${PEOPLE.priya.id}' AND date = '${TODAY}'`)).toEqual([['55']])
  })
})

test.describe('the shift log switched off', () => {
  test.use({ startFrom: 'demo', viewer: 'staff', allowedConsoleErrors: [/status of 404/] })
  test.afterAll(() => resetDatabase('demo'))

  // Lane 9. The Today page the sign-in lands on may still be asking for the log when the module goes off.
  test('with the module off, Today hides the log and its route answers 404', async ({ page }, testInfo) => {
    await scheduleToday('teo', 0, 1439)
    await sql(`UPDATE business SET modules = (SELECT json_group_array(value) FROM json_each(modules) WHERE value != 'shift_log')`)
    await page.goto('/')
    await shellReady(page)
    await expect(page.getByTestId('today-date')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Your shift' })).toBeVisible()
    await expect(page.getByTestId('shift-log')).toHaveCount(0)
    const response = await page.request.get(`${APP_URL}/api/log/today`)
    expect(response.status()).toBe(404)
    await page.screenshot({ path: testInfo.outputPath('log-off.png'), fullPage: true })
  })
})

test.describe('the shift log for managers', () => {
  test.use({ startFrom: 'demo', viewer: 'manager' })
  test.afterAll(() => resetDatabase('demo'))

  // Lane 2.
  test('a manager defines a number field and a times field, and staff on shift see both on Today', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await scheduleToday('teo', 0, 1439)
    await page.goto('/log/fields')
    await shellReady(page)
    const card = page.locator('#log-fields')

    for (const [label, kind] of [
      ['Test count', 'Number'],
      ['Test moments', 'Times'],
    ] as const) {
      await card.getByRole('button', { name: 'Add field' }).click()
      const sheet = page.getByRole('dialog', { name: 'Add a field' })
      await sheet.getByLabel('Name').fill(label)
      await sheet.getByLabel('Kind of answer').selectOption({ label: kind })
      await sheet.getByRole('button', { name: 'Add field' }).click()
      await expect(sheet).toBeHidden()
      await expect(card.getByTestId('log-field-row').filter({ hasText: label })).toBeVisible()
    }
    await page.screenshot({ path: testInfo.outputPath('fields.png'), fullPage: true })

    await signOut(page)
    await signInAs(page, 'staff')
    await page.goto('/')
    await shellReady(page)
    await expect(shiftLog(page).getByLabel('Test count')).toBeVisible()
    await expect(shiftLog(page).getByRole('button', { name: 'Add the time now to Test moments' })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('fields-today.png'), fullPage: true })
  })

  // Lane 5.
  test('a day with two shifts shows each shift’s entries under its person', async ({ page }, testInfo) => {
    await clearToday('teo')
    await clearToday('priya')
    await scheduleToday('teo', 9 * 60, 13 * 60)
    await scheduleToday('priya', 13 * 60, 18 * 60)
    await logged('teo', CUSTOMERS, 31)
    await logged('priya', CUSTOMERS, 47)
    await logged('priya', 'log-demo-notes', 'Window display needs fixing')
    await page.goto(`/day/${TODAY}`)
    await shellReady(page)
    const log = page.getByTestId('day-log')
    const teo = log.getByRole('region', { name: /^Teo Marsh/ })
    const priya = log.getByRole('region', { name: /^Priya Lark/ })
    await expect(teo).toContainText('9:00 AM – 1:00 PM')
    await expect(teo.getByRole('definition').first()).toHaveText('31')
    await expect(priya).toContainText('1:00 PM – 6:00 PM')
    await expect(priya.getByRole('definition').first()).toHaveText('47')
    await expect(priya).toContainText('Window display needs fixing')
    await expect(teo).not.toContainText('Window display needs fixing')
    await page.screenshot({ path: testInfo.outputPath('log-day.png'), fullPage: true })
  })

  // Lane 6.
  test('a number field’s trend over 30 days has labelled axes and the values of its entries', async ({ page }, testInfo) => {
    await page.goto('/log')
    await shellReady(page)
    const trend = page.getByTestId('log-trend')
    const chart = trend.getByRole('img', { name: /Customers served, daily totals/ })
    await expect(chart).toBeVisible()
    await expect(chart.getByText('Customers served, daily total')).toBeVisible()
    await expect(chart.getByText('Day', { exact: true })).toBeVisible()

    const stored = (await sql(
      `SELECT date, sum(CAST(value AS REAL)) FROM log_entry WHERE field_id = '${CUSTOMERS}' AND date BETWEEN '${addDays(TODAY, -29)}' AND '${TODAY}' GROUP BY date ORDER BY date`,
    )) as Array<[string, number]>
    expect(stored.length).toBeGreaterThan(20)
    const bars = chart.getByTestId('trend-bar')
    await expect(bars).toHaveCount(stored.length)
    const shown = await bars.evaluateAll((nodes) => nodes.map((node) => [node.getAttribute('data-date'), Number(node.getAttribute('data-total'))]))
    expect(shown).toEqual(stored)

    await trend.getByText('Show each day’s numbers').click()
    await expect(trend.getByTestId('trend-row')).toHaveCount(stored.length)
    await expect(trend.getByTestId('trend-row').first().getByRole('cell').first()).toHaveText(String(stored[0]?.[1]))
    await page.screenshot({ path: testInfo.outputPath('log-trend.png'), fullPage: true })
  })

  // Lane 7.
  test('an archived field leaves Today and its past entries stay in the day view', async ({ page }, testInfo) => {
    const yesterday = addDays(TODAY, -1)
    await logged('teo', 'log-demo-notes', 'Till drawer sticks', yesterday)
    await page.goto('/log/fields')
    await shellReady(page)
    await page.getByRole('button', { name: 'Edit Notes for the next shift' }).click()
    const sheet = page.getByRole('dialog', { name: 'Notes for the next shift' })
    await sheet.getByRole('button', { name: 'Archive field' }).click()
    await expect(sheet).toBeHidden()
    await expect(page.getByRole('list', { name: 'Archived fields' })).toContainText('Notes for the next shift')
    await page.screenshot({ path: testInfo.outputPath('field-archived.png'), fullPage: true })

    await page.goto(`/day/${yesterday}`)
    const teo = page.getByTestId('day-log').getByRole('region', { name: /^Teo Marsh/ })
    await expect(teo).toContainText('Notes for the next shift (archived)')
    await expect(teo).toContainText('Till drawer sticks')
    await page.screenshot({ path: testInfo.outputPath('field-archived-day.png'), fullPage: true })

    await scheduleToday('teo', 0, 1439)
    await signOut(page)
    await signInAs(page, 'staff')
    await page.goto('/')
    await shellReady(page)
    await expect(shiftLog(page).getByLabel('Customers served')).toBeVisible()
    await expect(shiftLog(page).getByLabel('Notes for the next shift')).toHaveCount(0)
  })

  // Lane 8.
  test('a renamed field shows its past entries under the new name', async ({ page }, testInfo) => {
    const yesterday = addDays(TODAY, -1)
    await page.goto('/log/fields')
    await shellReady(page)
    await page.getByRole('button', { name: 'Edit Customers served' }).click()
    const sheet = page.getByRole('dialog', { name: 'Customers served' })
    await expect(sheet.getByLabel('Kind of answer')).toBeDisabled()
    await sheet.getByLabel('Name').fill('Customers through the door')
    await sheet.getByRole('button', { name: 'Save field' }).click()
    await expect(sheet).toBeHidden()

    await page.goto(`/day/${yesterday}`)
    const log = page.getByTestId('day-log')
    await expect(log).not.toContainText('Customers served')
    const [[personId, value]] = (await sql(`SELECT person_id, value FROM log_entry WHERE field_id = '${CUSTOMERS}' AND date = '${yesterday}'`)) as [[string, string]]
    const name = Object.values(PEOPLE).find((person) => person.id === personId)?.name ?? ''
    const row = log.getByRole('region', { name: new RegExp(`^${name}`) })
    await expect(row.getByRole('term').first()).toHaveText('Customers through the door')
    await expect(row.getByRole('definition').first()).toHaveText(value)
    await page.screenshot({ path: testInfo.outputPath('field-renamed.png'), fullPage: true })
  })
})

test.describe('a log entry that could not be saved', () => {
  test.use({
    startFrom: 'demo',
    viewer: 'staff',
    allowedConsoleErrors: [/ERR_FAILED|ERR_INTERNET_DISCONNECTED|Failed to fetch|Failed to load resource/],
  })
  test.afterAll(() => resetDatabase('demo'))

  const entries = '**/api/log/entries'
  const stored = () => sql(`SELECT value FROM log_entry WHERE field_id = '${CUSTOMERS}' AND date = '${TODAY}'`)

  test('a count that failed to send stays marked as not saved, and leaving the field again sends it', async ({ page }, testInfo) => {
    await scheduleToday('teo', 0, 1439)
    await page.goto('/')
    await shellReady(page)
    const count = shiftLog(page).getByRole('textbox', { name: 'Customers served' })
    const notSaved = customersNotSaved(page)

    await count.fill('10')
    await count.press('Enter')
    await expect(shiftLog(page).getByTestId('log-status')).toHaveText('Saved Customers served.')

    await page.route(entries, (route) => route.abort('failed'))
    await count.fill('42')
    await count.press('Tab')
    await expect(notSaved).toContainText('Not saved.')
    await expect(shiftLog(page).getByTestId('log-status'), 'the earlier Saved line is gone').toHaveText('')
    await expect(count).toHaveValue('42')
    const retry = notSaved.getByRole('button', { name: 'Try saving Customers served again' })
    expect((await retry.boundingBox())?.height, 'the retry control is at least 44 px').toBeGreaterThanOrEqual(44)
    expect(await hasNoHorizontalScroll(page)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('not-saved.png'), fullPage: true })
    expect(await stored()).toEqual([['10']])

    // Leaving the field again while the connection is still down does not clear the message.
    await count.focus()
    await count.press('Tab')
    await expect(notSaved).toContainText('Not saved.')

    await page.unroute(entries)
    await count.focus()
    await count.press('Tab')
    await expect(shiftLog(page).getByTestId('log-status')).toHaveText('Saved Customers served.')
    await expect(notSaved).toHaveText('')
    expect(await stored()).toEqual([['42']])
    await page.reload()
    await expect(shiftLog(page).getByRole('textbox', { name: 'Customers served' })).toHaveValue('42')
  })

  test('Enter and the Try again button also send a change that failed', async ({ page }) => {
    await scheduleToday('teo', 0, 1439)
    await page.goto('/')
    await shellReady(page)
    const count = shiftLog(page).getByRole('textbox', { name: 'Customers served' })
    const notSaved = customersNotSaved(page)

    await page.route(entries, (route) => route.abort('failed'))
    await count.fill('7')
    await count.press('Enter')
    await expect(notSaved).toContainText('Not saved.')
    await page.unroute(entries)
    await count.press('Enter')
    await expect(notSaved).toHaveText('')
    expect(await stored()).toEqual([['7']])

    await page.route(entries, (route) => route.abort('failed'))
    await count.fill('8')
    await count.press('Enter')
    await expect(notSaved).toContainText('Not saved.')
    await page.unroute(entries)
    await notSaved.getByRole('button', { name: 'Try saving Customers served again' }).click()
    await expect(notSaved).toHaveText('')
    await expect(count).toHaveValue('8')
    expect(await stored()).toEqual([['8']])
  })

  test('a time stamp that failed to save says so and can be sent again', async ({ page }) => {
    await scheduleToday('teo', 0, 1439)
    await page.goto('/')
    await shellReady(page)
    const times = shiftLog(page).getByTestId('log-times')
    await page.route('**/api/log/stamps', (route) => route.abort('failed'))
    await times.getByRole('button', { name: 'Add the time now to Deliveries arrived' }).click()
    await expect(times.getByTestId('log-save-state')).toContainText('Not saved.')
    await expect(times.getByRole('listitem'), 'the tapped time stays on screen beside the message').toHaveCount(1)
    expect(await sql(`SELECT count(*) FROM log_entry WHERE field_id = '${DELIVERIES}' AND date = '${TODAY}'`)).toEqual([[0]])
    await page.unroute('**/api/log/stamps')
    await times.getByRole('button', { name: 'Try saving Deliveries arrived again' }).click()
    await expect(times.getByRole('listitem')).toHaveCount(1)
    await expect(times.getByTestId('log-save-state')).toHaveText('')
  })

  test('a refusal from the server shows its reason beside the field and is not sent again by leaving the field', async ({ page }) => {
    await scheduleToday('teo', 0, 1439)
    await page.goto('/')
    await shellReady(page)
    const count = shiftLog(page).getByRole('textbox', { name: 'Customers served' })
    let requests = 0
    await page.route(entries, (route) => {
      requests += 1
      return route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'invalid', message: 'That value is not allowed.', fields: { value: 'The till says that is too many.' } } }),
      })
    })
    await count.fill('999')
    await count.press('Tab')
    await expect(count).toHaveAccessibleDescription(/The till says that is too many\./)
    await expect(customersNotSaved(page)).toHaveText('')
    await expect(count).toHaveValue('999')
    await count.focus()
    await count.press('Tab')
    await count.focus()
    await count.press('Enter')
    expect(requests, 'the same refused value is sent once').toBe(1)
    expect(await stored()).toEqual([])
  })
})

test.describe('a log entry that is waiting to save', () => {
  test.use({
    startFrom: 'demo',
    viewer: 'staff',
    allowedConsoleErrors: [/ERR_FAILED|ERR_INTERNET_DISCONNECTED|Failed to fetch|Failed to load resource/],
  })
  test.afterAll(() => resetDatabase('demo'))

  const entries = '**/api/log/entries'
  const stored = () => sql(`SELECT value FROM log_entry WHERE field_id = '${CUSTOMERS}' AND date = '${TODAY}'`)
  const countField = (page: Page) => shiftLog(page).getByRole('textbox', { name: 'Customers served' })

  test('with no connection a count says it is waiting, and saves by itself when the connection is back', async ({ page, context }, testInfo) => {
    await scheduleToday('teo', 0, 1439)
    await page.goto('/')
    await shellReady(page)
    const count = countField(page)
    const state = customersNotSaved(page)
    await count.fill('10')
    await count.press('Enter')
    await expect(shiftLog(page).getByTestId('log-status')).toHaveText('Saved Customers served.')

    await context.setOffline(true)
    await count.fill('42')
    await count.press('Tab')
    await expect(state).toContainText('Waiting for a connection')
    await expect(shiftLog(page).getByTestId('log-status'), 'the earlier Saved line is gone').toHaveText('')
    await expect(count).toHaveValue('42')
    await page.screenshot({ path: testInfo.outputPath('waiting.png'), fullPage: true })
    expect(await stored()).toEqual([['10']])

    await context.setOffline(false)
    await expect(shiftLog(page).getByTestId('log-status')).toHaveText('Saved Customers served.')
    await expect(state).toHaveText('')
    await expect.poll(stored).toEqual([['42']])
    await page.reload()
    await expect(countField(page)).toHaveValue('42')
  })

  test('changing a count back while the first request is still out leaves the original value saved', async ({ page }) => {
    await scheduleToday('teo', 0, 1439)
    await logged('teo', CUSTOMERS, 5)
    await page.goto('/')
    await shellReady(page)
    const count = countField(page)
    await expect(count).toHaveValue('5')

    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    let reached: () => void = () => {}
    const first = new Promise<void>((resolve) => (reached = resolve))
    let requests = 0
    await page.route(entries, async (route) => {
      requests += 1
      if (requests === 1) {
        reached()
        await gate
      }
      await route.continue()
    })
    await count.fill('7')
    await count.press('Tab')
    await first
    await count.fill('5')
    await count.press('Tab')
    release()

    await expect(shiftLog(page).getByTestId('log-status')).toHaveText('Saved Customers served.')
    await expect(count).toHaveValue('5')
    await expect(customersNotSaved(page)).toHaveText('')
    await expect.poll(stored).toEqual([['5']])
    expect(requests, 'the original value was sent after the first answer').toBe(2)
    await page.reload()
    await expect(countField(page)).toHaveValue('5')
  })

  test('editing a count back to the saved value after a failure clears the not-saved message', async ({ page }) => {
    await scheduleToday('teo', 0, 1439)
    await logged('teo', CUSTOMERS, 5)
    await page.goto('/')
    await shellReady(page)
    const count = countField(page)
    const state = customersNotSaved(page)
    let requests = 0
    await page.route(entries, (route) => {
      requests += 1
      return route.abort('failed')
    })
    await count.fill('9')
    await count.press('Tab')
    await expect(state).toContainText('Not saved.')
    expect(requests).toBe(1)

    await count.fill('5')
    await expect(state).toHaveText('')
    await count.press('Tab')
    await expect(state).toHaveText('')
    expect(requests, 'nothing stale was sent again').toBe(1)
    expect(await stored()).toEqual([['5']])
  })
})

test.describe('a log entry that outlives the page it was typed on', () => {
  test.use({
    startFrom: 'demo',
    viewer: 'staff',
    allowedConsoleErrors: [/ERR_FAILED|ERR_INTERNET_DISCONNECTED|Failed to fetch|Failed to load resource/],
  })
  test.afterAll(() => resetDatabase('demo'))

  const entries = '**/api/log/entries'
  const stamps = '**/api/log/stamps'
  const stored = () => sql(`SELECT value FROM log_entry WHERE field_id = '${CUSTOMERS}' AND date = '${TODAY}'`)
  const countField = (page: Page) => shiftLog(page).getByRole('textbox', { name: 'Customers served' })
  const sections = (page: Page) => page.getByRole('navigation', { name: 'Sections' })

  /** Opens another page and returns to Today, online, so that the page's code is already loaded when the connection goes. */
  async function visitElsewhere(page: Page) {
    await sections(page).getByRole('link', { name: 'Schedule' }).click()
    await expect(page).toHaveURL(/\/schedule/)
    await sections(page).getByRole('link', { name: 'Today' }).click()
    await expect(shiftLog(page)).toBeVisible()
  }

  test('a count waiting for a connection is still shown, and still waiting, after leaving Today and coming back', async ({ page, context }) => {
    await scheduleToday('teo', 0, 1439)
    await page.goto('/')
    await shellReady(page)
    await visitElsewhere(page)

    await context.setOffline(true)
    await countField(page).fill('42')
    await countField(page).press('Tab')
    await expect(customersNotSaved(page)).toContainText('Waiting for a connection')
    await sections(page).getByRole('link', { name: 'Schedule' }).click()
    await expect(page).toHaveURL(/\/schedule/)
    await sections(page).getByRole('link', { name: 'Today' }).click()
    await expect(countField(page)).toHaveValue('42')
    await expect(customersNotSaved(page)).toContainText('Waiting for a connection')

    await context.setOffline(false)
    await expect(shiftLog(page).getByTestId('log-status')).toHaveText('Saved Customers served.')
    await expect(customersNotSaved(page)).toHaveText('')
    await expect(countField(page)).toHaveValue('42')
    await expect.poll(stored).toEqual([['42']])
    await page.reload()
    await expect(countField(page)).toHaveValue('42')
  })

  test('a save that failed while the person was on another page shows as not saved on return, with a working retry', async ({ page }) => {
    await scheduleToday('teo', 0, 1439)
    await logged('teo', CUSTOMERS, 5)
    await page.goto('/')
    await shellReady(page)
    await visitElsewhere(page)
    await expect(countField(page)).toHaveValue('5')

    let fail: () => void = () => {}
    const gate = new Promise<void>((resolve) => (fail = resolve))
    await page.route(entries, async (route) => {
      await gate
      await route.abort('failed')
    })
    await countField(page).fill('9')
    await countField(page).press('Tab')
    await sections(page).getByRole('link', { name: 'Schedule' }).click()
    await expect(page).toHaveURL(/\/schedule/)
    fail()
    await sections(page).getByRole('link', { name: 'Today' }).click()
    await expect(countField(page)).toHaveValue('9')
    await expect(customersNotSaved(page)).toContainText('Not saved.')
    expect(await stored()).toEqual([['5']])

    await page.unroute(entries)
    await customersNotSaved(page).getByRole('button', { name: 'Try saving Customers served again' }).click()
    await expect(shiftLog(page).getByTestId('log-status')).toHaveText('Saved Customers served.')
    await expect.poll(stored).toEqual([['9']])
    await page.reload()
    await expect(countField(page)).toHaveValue('9')
  })

  test('two time stamps that both failed are both sent again, and the message counts them', async ({ page }) => {
    await scheduleToday('teo', 0, 1439)
    await page.goto('/')
    await shellReady(page)
    const times = shiftLog(page).getByTestId('log-times')
    const add = times.getByRole('button', { name: 'Add the time now to Deliveries arrived' })
    await page.route(stamps, (route) => route.abort('failed'))
    await add.click()
    await expect(times.getByTestId('log-save-state')).toContainText('Not saved.')
    await page.waitForTimeout(20)
    await add.click()
    await expect(times.getByTestId('log-save-state')).toContainText('2 times are not saved.')
    await expect(times.getByRole('listitem'), 'both tapped times stay on screen beside the message').toHaveCount(2)
    expect(await sql(`SELECT count(*) FROM log_entry WHERE field_id = '${DELIVERIES}' AND date = '${TODAY}'`)).toEqual([[0]])

    await page.unroute(stamps)
    await times.getByRole('button', { name: 'Try saving Deliveries arrived again' }).click()
    await expect(times.getByRole('listitem')).toHaveCount(2)
    await expect(times.getByTestId('log-save-state')).toHaveText('')
    await page.reload()
    await expect(shiftLog(page).getByTestId('log-times').getByRole('listitem')).toHaveCount(2)
  })

  const onlyNew = (held: string[], removed: string) => held.length === 1 && held[0] !== removed
  const storedTimes = async () => {
    const rows = (await sql(`SELECT value FROM log_entry WHERE field_id = '${DELIVERIES}' AND date = '${TODAY}'`)) as Array<[string]>
    return rows.length === 0 ? [] : (JSON.parse(rows[0]?.[0] ?? '[]') as string[])
  }

  test('offline, a new time and the removal of an earlier one both land when the connection is back', async ({ page, context }) => {
    await scheduleToday('teo', 0, 1439)
    const first = new Date(Date.now() - 3_600_000).toISOString()
    await logged('teo', DELIVERIES, [first])
    await page.goto('/')
    await shellReady(page)
    const times = shiftLog(page).getByTestId('log-times')
    await expect(times.getByRole('listitem')).toHaveCount(1)
    const sent: Array<{ method: string; body: Record<string, unknown> }> = []
    page.on('request', (request) => {
      if (request.url().endsWith('/api/log/stamps')) sent.push({ method: request.method(), body: request.postDataJSON() as Record<string, unknown> })
    })

    await context.setOffline(true)
    await times.getByRole('button', { name: 'Add the time now to Deliveries arrived' }).click()
    await expect(times.getByTestId('log-save-state')).toContainText('Waiting for a connection')
    await times.getByRole('button', { name: `Remove ${clock(new Date(first))}` }).click()
    await expect(times.getByRole('listitem')).toHaveCount(1)
    await expect(times.locator(`time[datetime="${first}"]`)).toHaveCount(0)
    await expect(times.getByTestId('log-save-state')).toContainText('Waiting for a connection')
    expect(await storedTimes()).toEqual([first])

    await context.setOffline(false)
    await expect.poll(async () => onlyNew(await storedTimes(), first), 'only the new time is stored').toBe(true)
    const [kept] = await storedTimes()
    await expect(times.getByTestId('log-save-state')).toHaveText('')
    await expect(times.locator('time')).toHaveAttribute('datetime', kept ?? '')
    expect(sent.map((request) => request.method)).toEqual(['POST', 'DELETE'])
    expect(sent[1]?.body, 'the removal carries one moment, never a list').toMatchObject({ at: first })
    expect(sent[1]?.body).not.toHaveProperty('value')

    await page.reload()
    await expect(shiftLog(page).getByTestId('log-times').locator('time')).toHaveAttribute('datetime', kept ?? '')
  })

  test('a removal that failed stays not saved, is sent again as the same removal, and a time added meanwhile survives', async ({ page }) => {
    await scheduleToday('teo', 0, 1439)
    const first = new Date(Date.now() - 3_600_000).toISOString()
    await logged('teo', DELIVERIES, [first])
    await page.goto('/')
    await shellReady(page)
    const times = shiftLog(page).getByTestId('log-times')
    const state = times.getByTestId('log-save-state')
    await expect(times.getByRole('listitem')).toHaveCount(1)

    const removals: unknown[] = []
    await page.route(stamps, (route) => {
      if (route.request().method() !== 'DELETE') return route.continue()
      removals.push(route.request().postDataJSON())
      return route.abort('failed')
    })
    await times.getByRole('button', { name: /^Remove / }).click()
    await expect(state).toContainText('Not saved.')
    await expect(times.getByRole('listitem')).toHaveCount(0)

    await times.getByRole('button', { name: 'Add the time now to Deliveries arrived' }).click()
    await expect(times.getByRole('listitem')).toHaveCount(1)
    await expect(times.locator(`time[datetime="${first}"]`)).toHaveCount(0)
    await expect(state).toContainText('Not saved.')
    expect(await storedTimes(), 'nothing the Worker holds changed while removals fail').toEqual([first])
    expect(removals.length).toBeGreaterThanOrEqual(2)
    for (const body of removals) expect(body, 'each attempt is the same one-moment removal').toEqual(expect.objectContaining({ at: first }))

    await page.unroute(stamps)
    await times.getByRole('button', { name: 'Try saving Deliveries arrived again' }).click()
    await expect.poll(async () => onlyNew(await storedTimes(), first), 'only the new time is stored').toBe(true)
    await expect(state).toHaveText('')
    await expect(times.getByRole('listitem')).toHaveCount(1)
    await page.reload()
    await expect(shiftLog(page).getByTestId('log-times').getByRole('listitem')).toHaveCount(1)
  })
})
