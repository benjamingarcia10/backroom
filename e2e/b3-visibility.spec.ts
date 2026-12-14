import type { MyShiftsResponse, ScheduleWeekResponse } from '../src/shared/api.ts'
import { MAIN_STREET, WEEK, dayOf, gridCell, openWeek, seedWeek, shift } from './support/schedule.ts'
import { expect, hasNoHorizontalScroll, overflowingElements, resetDatabase, shellReady, sql, test } from './support/test.ts'

test.describe('what staff see', () => {
  test.use({ startFrom: 'demo', viewer: 'staff' })
  test.afterAll(() => resetDatabase('demo'))

  // Lane 5.
  test('nothing from a draft week, in the pages or in the API', async ({ page }, testInfo) => {
    await seedWeek(WEEK, 'draft', [
      { id: 'draft-1', person: 'teo', date: dayOf(0), starts: 540, ends: 1020 },
      { id: 'draft-2', person: 'priya', date: dayOf(1), starts: 540, ends: 1020 },
    ])
    await page.goto(`/schedule?view=team&week=${WEEK}`)
    await shellReady(page)
    await expect(page.getByRole('heading', { name: 'Not published yet' })).toBeVisible()
    await expect(page.locator('[data-shift-id]')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Publish' })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('draft-hidden.png') })

    await page.goto('/schedule')
    await expect(page.getByRole('list', { name: 'This week, your shifts' })).toBeVisible()
    await expect(page.getByTestId(`my-total-${WEEK}`)).toHaveCount(0)

    const week: ScheduleWeekResponse = await (await page.request.get(`/api/schedule/week?location=${MAIN_STREET}&date=${WEEK}`)).json()
    expect(week.shifts).toEqual([])
    expect(week.state).toBe('draft')
    const mine: MyShiftsResponse = await (await page.request.get('/api/schedule/mine?from=2032-01-01')).json()
    expect(mine.shifts).toEqual([])
    const write = await page.request.post('/api/schedule/weeks/publish', {
      data: { locationId: MAIN_STREET, weekStart: WEEK },
      headers: { origin: new URL(page.url()).origin },
    })
    expect(write.status()).toBe(403)
  })

  test('their own published shifts by week with totals, and who is working', async ({ page, isMobile }) => {
    await seedWeek(WEEK, 'published', [
      { id: 'mine-1', person: 'teo', date: dayOf(0), starts: 540, ends: 1020 },
      { id: 'mine-2', person: 'teo', date: dayOf(3), starts: 1080, ends: 60 },
      { id: 'theirs-1', person: 'priya', date: dayOf(0), starts: 600, ends: 900 },
    ])
    await page.goto('/schedule')
    await shellReady(page)
    await expect(page.getByTestId(`my-total-${WEEK}`)).toHaveText('2 shifts · 15 h')
    const list = page.getByRole('list', { name: 'Week of May 3 – 9, your shifts' })
    await expect(list.getByRole('listitem')).toHaveCount(2)
    await expect(list.getByRole('listitem').last()).toContainText('6:00 PM – 1:00 AM · Main Street')
    expect(await hasNoHorizontalScroll(page)).toBe(true)
    expect(await overflowingElements(page)).toEqual([])

    await page.getByText('Team', { exact: true }).click()
    await expect(page).toHaveURL(/view=team/)
    await openWeek(page, WEEK, dayOf(0))
    await expect(page.getByText('Priya Lark, Monday, May 3, 10:00 AM – 3:00 PM, 5 h')).toBeAttached()
    await expect(page.getByText('Teo Marsh, Monday, May 3, 9:00 AM – 5:00 PM, 8 h')).toBeAttached()
    await expect(shift(page, /Priya Lark/), 'staff cannot open a shift').toHaveCount(0)
    if (!isMobile) await expect(page.getByRole('rowheader')).toHaveCount(3)
    expect(await hasNoHorizontalScroll(page)).toBe(true)
  })
})

test.describe('special days', () => {
  test.use({ startFrom: 'demo', viewer: 'manager' })
  test.afterAll(() => resetDatabase('demo'))

  // Lane 8.
  test('a closure and a holiday-hours day show their label, and the closure takes no shift', async ({ page, isMobile }, testInfo) => {
    await sql(
      `INSERT INTO special_day (id, location_id, date, label, opens, closes) VALUES
        ('sd-closure', NULL, '${dayOf(2)}', 'Inventory day', NULL, NULL),
        ('sd-holiday', '${MAIN_STREET}', '${dayOf(3)}', 'Holiday hours', 600, 840)`,
    )
    await openWeek(page, WEEK, dayOf(2))

    if (isMobile) {
      await expect(page.getByTestId('day-total')).toContainText('Inventory day · Closed')
      await expect(page.getByRole('heading', { name: 'Closed' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Add shift', exact: true })).toHaveCount(0)
      await page.getByRole('button', { name: /^Thursday, May 6/ }).click()
      await expect(page.getByTestId('day-total')).toContainText('Holiday hours · 10:00 AM – 2:00 PM')
      await page.getByRole('button', { name: 'Add shift', exact: true }).click()
    } else {
      await expect(page.getByTestId(`special-${dayOf(2)}`)).toContainText('Inventory day')
      await expect(page.getByTestId(`special-${dayOf(2)}`)).toContainText('Closed')
      await expect(page.getByTestId(`special-${dayOf(3)}`)).toContainText('Holiday hours')
      await expect(page.getByTestId(`special-${dayOf(3)}`)).toContainText('10 AM – 2 PM')
      await expect(page.getByRole('columnheader', { name: /Wednesday, May 5.*Inventory day, closed/ })).toBeVisible()
      await expect(page.locator(`td[data-date="${dayOf(2)}"] button`), 'no cell of the closed day offers to add').toHaveCount(0)
      await expect(page.locator(`td[data-date="${dayOf(2)}"][data-closed]`)).toHaveCount(6)
      await gridCell(page, 'teo', dayOf(3)).getByRole('button', { name: /^Add a shift/ }).click()
    }
    const editor = page.getByRole('dialog', { name: 'Add a shift' })
    await expect(editor.getByLabel('Day').locator('option', { hasText: 'Inventory day, closed' })).toBeDisabled()
    await page.screenshot({ path: testInfo.outputPath('special-days.png') })

    const refused = await page.request.post('/api/schedule/shifts', {
      data: { locationId: MAIN_STREET, personId: 'per-demo-staff-1', date: dayOf(2), starts: 540, ends: 1020 },
      headers: { origin: new URL(page.url()).origin },
    })
    expect(refused.status()).toBe(409)
    expect((await refused.json()).error).toMatchObject({ code: 'closed', message: expect.stringContaining('Inventory day') })
    expect(await sql(`SELECT count(*) FROM shift WHERE date = '${dayOf(2)}'`)).toEqual([[0]])
  })
})

test.describe('when the week cannot load', () => {
  test.use({ startFrom: 'demo', viewer: 'manager', allowedConsoleErrors: [/Failed to load resource/] })
  test.afterAll(() => resetDatabase('demo'))

  test('the page says so and tries again', async ({ page }) => {
    let failing = true
    await page.route('**/api/schedule/week*', (route) =>
      failing
        ? route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'Something went wrong. Try again.' } } })
        : route.continue(),
    )
    await page.goto(`/schedule?view=team&week=${WEEK}`)
    await expect(page.getByRole('heading', { name: 'This week could not load' })).toBeVisible({ timeout: 20_000 })
    failing = false
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByTestId('week-state')).toHaveText('Draft')
  })
})
