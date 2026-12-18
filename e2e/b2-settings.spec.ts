import type { Page } from '@playwright/test'
import {
  expect,
  hasNoHorizontalScroll,
  overflowingElements,
  resetDatabase,
  shellReady,
  sql,
  test,
} from './support/test.ts'
import { dayOf, openWeek, startShift } from './support/schedule.ts'

const saved = (page: Page, message: string) => expect(page.getByRole('region', { name: 'Notifications' }).getByText(message).last()).toBeVisible()

test.describe('settings', () => {
  test.use({ startFrom: 'demo' })
  test.afterAll(() => resetDatabase('demo'))

  test('switching the handbook off removes it from the navigation and its page', async ({ page, isMobile }) => {
    const nav = () => (isMobile ? page.getByRole('main') : page.getByRole('navigation', { name: 'Sections' }))
    await page.goto(isMobile ? '/more' : '/')
    await shellReady(page)
    await expect(nav().getByRole('link', { name: 'Handbook' })).toBeVisible()

    await page.goto('/settings')
    await page.getByRole('switch', { name: 'Handbook' }).uncheck()
    await saved(page, 'Features updated.')
    await expect(page.getByRole('switch', { name: 'Handbook' })).not.toBeChecked()

    if (isMobile) await page.goto('/more')
    await expect(nav().getByRole('link', { name: 'Announcements' })).toBeVisible()
    await expect(nav().getByRole('link', { name: 'Handbook' })).toHaveCount(0)

    await page.goto('/handbook')
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible()
    expect(await sql('SELECT modules FROM business')).toEqual([[expect.not.stringContaining('handbook')]])
    expect(await sql("SELECT count(*) FROM audit_event WHERE action = 'business.modules_changed'")).toEqual([[1]])
  })

  test('switching the schedule off takes the modules that need it along', async ({ page }) => {
    await page.goto('/settings')
    await shellReady(page)
    await page.getByRole('switch', { name: 'Schedule', exact: true }).uncheck()
    await saved(page, 'Features updated.')

    for (const name of ['Time off', 'Trades and cover', 'Hours', 'Google Calendar sync']) {
      await expect(page.getByRole('switch', { name })).toBeDisabled()
      await expect(page.getByRole('switch', { name })).not.toBeChecked()
    }
    await expect(page.getByText('Needs Schedule switched on.').first()).toBeVisible()
    await expect(page.getByRole('switch', { name: 'Handbook' })).toBeChecked()
  })

  test.describe('once weeks exist', () => {
    test.use({ allowedConsoleErrors: [/409/] })

    test('a new time zone shows on the home page after a reload, and the week start is refused', async ({ page }) => {
      await page.goto('/settings')
      await shellReady(page)
      await page.getByRole('button', { name: 'Edit business' }).click()
      const sheet = page.getByRole('dialog', { name: 'Business' })
      await expect(sheet.getByLabel('Business name')).toBeFocused()
      await sheet.getByLabel('Week starts on').selectOption({ label: 'Wednesday' })
      await sheet.getByRole('button', { name: 'Save changes' }).click()
      await expect(sheet.getByText('The week start can only be chosen before the first week is built.').last()).toBeVisible()

      await sheet.getByLabel('Week starts on').selectOption({ label: 'Monday' })
      // Fourteen hours ahead of UTC, so for most of any day its date differs from the demo's Chicago.
      await sheet.getByLabel('Time zone').selectOption('Pacific/Kiritimati')
      await sheet.getByRole('button', { name: 'Save changes' }).click()
      await expect(sheet).toBeHidden()
      await expect(page.getByRole('definition').filter({ hasText: 'Pacific/Kiritimati' })).toBeVisible()

      await page.goto('/')
      await page.reload()
      await shellReady(page)
      const there = new Intl.DateTimeFormat('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        timeZone: 'Pacific/Kiritimati',
      }).format(new Date())
      await expect(page.getByTestId('today-date')).toHaveText(there)
      await expect(page.getByTestId('today-week')).toHaveText(/^Week of Mon, \w+ \d+ – Sun, \w+ \d+$/)
      expect(await sql('SELECT time_zone, week_start FROM business')).toEqual([['Pacific/Kiritimati', 1]])
    })
  })

  test('the pay period changes, and a monthly one drops its first-day question', async ({ page }) => {
    await page.goto('/settings')
    await shellReady(page)
    await page.getByRole('button', { name: 'Edit pay period' }).click()
    const sheet = page.getByRole('dialog', { name: 'Pay period' })
    await expect(sheet.getByLabel('First day of a pay period')).toHaveValue('2026-01-05')
    await sheet.getByText('Every month', { exact: true }).click()
    await expect(sheet.getByLabel('First day of a pay period')).toHaveCount(0)
    await sheet.getByRole('button', { name: 'Save changes' }).click()
    await expect(sheet).toBeHidden()
    await expect(page.getByRole('definition').filter({ hasText: 'Every month' })).toBeVisible()
    expect(await sql('SELECT pay_period, pay_period_anchor FROM business')).toEqual([['monthly', null]])
  })

  test('a location gets new hours, a bad closing time is caught, and the last location cannot be archived', async ({ page }) => {
    await page.goto('/settings')
    await shellReady(page)
    const locations = page.getByRole('list', { name: 'Locations' })
    await locations.getByRole('button', { name: /Main Street/ }).click()
    let sheet = page.getByRole('dialog', { name: 'Main Street' })

    await sheet.getByLabel('Saturday closes').fill('09:00')
    await sheet.getByRole('button', { name: 'Save changes' }).click()
    await expect(sheet.getByLabel('Saturday closes')).toHaveAccessibleDescription(/Closing time must be after opening time\./)
    await expect(sheet.getByLabel('Saturday closes')).toBeFocused()

    await sheet.getByLabel('Saturday closes').fill('14:30')
    await sheet.getByRole('switch', { name: 'Sunday' }).check()
    await sheet.getByRole('button', { name: 'Save changes' }).click()
    await expect(sheet).toBeHidden()
    expect(await sql("SELECT weekday, opens, closes FROM location_hours WHERE location_id = 'loc-demo-main-street' AND weekday IN (0, 6) ORDER BY weekday")).toEqual([
      [0, 540, 1020],
      [6, 600, 870],
    ])

    await locations.getByRole('button', { name: /Riverside/ }).click()
    sheet = page.getByRole('dialog', { name: 'Riverside', exact: true })
    await sheet.getByRole('button', { name: 'Archive location' }).click()
    const confirm = page.getByRole('dialog', { name: 'Archive Riverside?' })
    await expect(confirm).toContainText('Its past shifts and hours are kept')
    await confirm.getByRole('button', { name: 'Archive', exact: true }).click()
    await expect(sheet).toBeHidden()
    await expect(locations.getByRole('button', { name: /Riverside/ })).toContainText('Archived')

    await locations.getByRole('button', { name: /Main Street/ }).click()
    await expect(page.getByRole('dialog', { name: 'Main Street' }).getByRole('button', { name: 'Archive location' })).toHaveCount(0)
  })

  test('shifts and special days are added and removed', async ({ page }) => {
    await page.goto('/settings')
    await shellReady(page)

    await page.getByRole('button', { name: 'Add shift' }).click()
    let sheet = page.getByRole('dialog', { name: 'Add a shift' })
    await sheet.getByRole('button', { name: 'Add shift' }).click()
    await expect(sheet.getByLabel('Shift name')).toHaveAccessibleDescription(/Give this shift a name\./)
    await sheet.getByLabel('Shift name').fill('Closing')
    await sheet.getByLabel('Starts').fill('16:00')
    await sheet.getByLabel('Ends').fill('21:30')
    await sheet.getByRole('button', { name: 'Add shift' }).click()
    await expect(sheet).toBeHidden()
    const shifts = page.getByRole('list', { name: 'Shifts' })
    await expect(shifts.getByRole('button', { name: /Closing/ })).toContainText('4:00 PM – 9:30 PM')

    await page.getByRole('button', { name: 'Add special day' }).click()
    sheet = page.getByRole('dialog', { name: 'Add a special day' })
    await sheet.getByLabel('What is the day?').fill('Closed for inventory')
    await sheet.getByLabel('Date').fill('2099-01-02')
    await sheet.getByRole('button', { name: 'Add special day' }).click()
    await expect(sheet).toBeHidden()
    const days = page.getByRole('list', { name: 'Special days' })
    await expect(days.getByRole('button', { name: /Closed for inventory/ })).toContainText('January 2, 2099')

    await days.getByRole('button', { name: /Closed for inventory/ }).click()
    sheet = page.getByRole('dialog', { name: 'Closed for inventory', exact: true })
    await sheet.getByRole('button', { name: 'Remove special day' }).click()
    await page.getByRole('dialog', { name: 'Remove Closed for inventory?' }).getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(sheet).toBeHidden()
    await expect(page.getByText('No special days')).toBeVisible()
    expect(await sql("SELECT name, starts, ends FROM shift_template WHERE name = 'Closing'")).toEqual([['Closing', 960, 1290]])

    await shifts.getByRole('button', { name: /Closing/ }).click()
    sheet = page.getByRole('dialog', { name: 'Closing', exact: true })
    await sheet.getByRole('button', { name: 'Remove shift' }).click()
    const confirm = page.getByRole('dialog', { name: 'Remove Closing?' })
    await expect(confirm).toContainText('Shifts already on the schedule keep their times')
    await confirm.getByRole('button', { name: 'Keep shift' }).click()
    await expect(confirm).toBeHidden()
    await sheet.getByRole('button', { name: 'Remove shift' }).click()
    await confirm.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(sheet).toBeHidden()
    expect(await sql("SELECT count(*) FROM shift_template WHERE name = 'Closing'")).toEqual([[0]])
  })

  test('a usual shift for Saturdays is offered only when adding a shift on a Saturday', async ({ page, isMobile }) => {
    await page.goto('/settings')
    await shellReady(page)

    await page.getByRole('button', { name: 'Add shift' }).click()
    const sheet = page.getByRole('dialog', { name: 'Add a shift' })
    await sheet.getByLabel('Shift name').fill('Brunch')
    await sheet.getByLabel('Starts').fill('10:00')
    await sheet.getByLabel('Ends').fill('14:00')
    const offeredOn = sheet.getByRole('group', { name: 'Offered on' })
    for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Sunday']) {
      const checkbox = page.getByRole('checkbox', { name: day, exact: true })
      await offeredOn.locator('label', { has: checkbox }).click()
      await expect(offeredOn.getByRole('checkbox', { name: day, exact: true })).not.toBeChecked()
    }
    await sheet.getByRole('button', { name: 'Add shift' }).click()
    await expect(sheet).toBeHidden()
    await expect(page.getByRole('list', { name: 'Shifts' }).getByRole('button', { name: /Brunch/ })).toContainText('Sat')
    expect(await sql("SELECT weekdays FROM shift_template WHERE name = 'Brunch'")).toEqual([[64]])

    const monday = dayOf(0)
    const saturday = dayOf(5)
    await openWeek(page)
    let editor = await startShift(page, isMobile, 'teo', monday)
    const usual = editor.getByRole('group', { name: 'Usual shifts' })
    await expect(usual.getByRole('button', { name: /^Morning/ })).toBeVisible()
    await expect(usual.getByRole('button', { name: /^Brunch/ }), 'not offered on a Monday').toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(editor).toBeHidden()

    editor = await startShift(page, isMobile, 'teo', saturday)
    await expect(usual.getByRole('button', { name: /^Brunch/ })).toBeVisible()
    await editor.getByLabel('Day').selectOption(monday)
    await expect(usual.getByRole('button', { name: /^Brunch/ }), 'gone once the day moves to Monday').toHaveCount(0)
  })

  test('a special day replaces the usual hours on the home page', async ({ page }) => {
    const [[today]] = (await sql("SELECT date('now', '-6 hours')")) as [[string]]
    await sql(`INSERT INTO special_day (id, location_id, date, label, opens, closes) VALUES ('sd-test', NULL, '${today}', 'Stocktake', NULL, NULL)`)
    await page.goto('/')
    await shellReady(page)
    const open = page.getByRole('list', { name: 'Locations' })
    await expect(open.getByRole('listitem').filter({ hasText: 'Main Street' })).toContainText('Stocktake')
    await expect(open.getByRole('listitem').filter({ hasText: 'Main Street' })).toContainText('Closed')
  })

  test('the page and its sheets fit the screen', async ({ page }) => {
    await page.goto('/settings')
    await shellReady(page)
    expect(await hasNoHorizontalScroll(page)).toBe(true)
    expect(await overflowingElements(page)).toEqual([])

    await page.getByRole('button', { name: 'Add location' }).click()
    const sheet = page.getByRole('dialog', { name: 'Add a location' })
    await expect(sheet.getByLabel('Location name')).toBeFocused()
    const viewport = page.viewportSize()
    // The sheet slides up, so its resting place is what counts.
    await expect
      .poll(async () => {
        const box = await sheet.boundingBox()
        return box ? box.y + box.height : Number.POSITIVE_INFINITY
      })
      .toBeLessThanOrEqual(viewport?.height ?? 0)
    const box = await sheet.boundingBox()
    expect(box && box.x).toBeGreaterThanOrEqual(0)
    expect(box && box.x + box.width).toBeLessThanOrEqual(viewport?.width ?? 0)
    expect(box && box.y, 'the page behind stays in sight above the sheet').toBeGreaterThanOrEqual(0)
    await expect(sheet.getByRole('button', { name: 'Add location', exact: true })).toBeInViewport()
  })
})
