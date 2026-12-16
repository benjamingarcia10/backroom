import type { Page } from '@playwright/test'
import { demo } from '../scripts/fixtures/demo.ts'
import { weekIdOf } from '../src/shared/schedule.ts'
import { addDays, addMonths, formatDate, formatDuration, formatMonth, formatTimeRange, formatTimeRangeShort, weekdayName, weekStartOf } from '../src/shared/time.ts'
import { PEOPLE } from './support/schedule.ts'
import { scheduleOn, TODAY } from './support/tasks.ts'
import { expect, resetDatabase, shellReady, sql, test } from './support/test.ts'

const RIVERSIDE = 'loc-demo-riverside'
const NEXT_MONTH_DAY = addDays(addMonths(TODAY, 1), 9)

async function openMyShifts(page: Page) {
  await page.goto('/schedule?view=mine')
  await shellReady(page)
}

const calendar = (page: Page) => page.getByTestId('my-calendar')
const day = (page: Page, date: string) => calendar(page).locator(`[data-date="${date}"]`)

test.describe('my shifts as a calendar', () => {
  test.use({ startFrom: 'demo', viewer: 'staff' })
  test.afterAll(() => resetDatabase('demo'))

  test.beforeEach(async () => {
    await sql(`DELETE FROM shift WHERE person_id = '${PEOPLE.teo.id}' AND date >= '${addDays(TODAY, -40)}'`)
    await scheduleOn('teo', TODAY, RIVERSIDE, 9 * 60, 13 * 60)
    await sql(`UPDATE shift SET note = 'Cover the counter' WHERE person_id = '${PEOPLE.teo.id}' AND date = '${TODAY}'`)
    await scheduleOn('teo', NEXT_MONTH_DAY, RIVERSIDE, 14 * 60, 18 * 60)
  })

  test('the list stays the default, and the calendar is remembered once chosen', async ({ page }) => {
    await openMyShifts(page)
    await expect(page.getByRole('radio', { name: 'List' })).toBeChecked()
    await page.getByText('Calendar', { exact: true }).click()
    await expect(calendar(page)).toBeVisible()
    await page.reload()
    await shellReady(page)
    await expect(page.getByRole('radio', { name: 'Calendar' })).toBeChecked()
    await expect(calendar(page)).toBeVisible()
  })

  test('the month starts on the business week start, marks today and moves between months', async ({ page, isMobile }) => {
    await page.addInitScript(() => localStorage.setItem('backroom.my-shifts-layout', 'calendar'))
    await openMyShifts(page)
    await expect(page.getByRole('heading', { name: formatMonth(TODAY) })).toBeVisible()
    await expect(calendar(page).getByRole('columnheader').first()).toHaveText(new RegExp(weekdayName(demo.business.weekStart, 'short')))
    await expect(day(page, TODAY)).toHaveAttribute('aria-current', 'date')
    await expect(day(page, TODAY)).toHaveAccessibleName(new RegExp(`^${formatDate(TODAY, 'full')}, today:`))
    if (!isMobile) await expect(day(page, TODAY)).toContainText(formatTimeRangeShort(9 * 60, 13 * 60))

    await page.getByRole('button', { name: 'Next month' }).click()
    await expect(page.getByRole('heading', { name: formatMonth(NEXT_MONTH_DAY) })).toBeVisible()
    await expect(day(page, NEXT_MONTH_DAY)).toHaveAccessibleName(/Teo Marsh/)
    if (!isMobile) await expect(day(page, NEXT_MONTH_DAY)).toContainText(formatTimeRangeShort(14 * 60, 18 * 60))

    await page.getByRole('button', { name: 'This month' }).click()
    await expect(page.getByRole('heading', { name: formatMonth(TODAY) })).toBeVisible()
    await expect(page.getByRole('button', { name: 'This month' })).toHaveCount(0)
  })

  test('a past month shows its published shifts, and a draft week shows nothing', async ({ page }) => {
    const past = addDays(addMonths(TODAY, -1), 4)
    await scheduleOn('teo', past, RIVERSIDE)
    const draftDay = addDays(addMonths(TODAY, -1), 20)
    const weekId = weekIdOf('loc-demo-main-street', weekStartOf(draftDay, demo.business.weekStart))
    await sql(`INSERT INTO schedule_week (id, location_id, week_start, state) VALUES ('${weekId}', 'loc-demo-main-street', '${weekStartOf(draftDay, demo.business.weekStart)}', 'draft') ON CONFLICT (id) DO UPDATE SET state = 'draft'`)
    await sql(`INSERT INTO shift (id, week_id, person_id, date, starts, ends) VALUES ('shift-e2e-draft', '${weekId}', '${PEOPLE.teo.id}', '${draftDay}', 600, 900)`)

    await page.addInitScript(() => localStorage.setItem('backroom.my-shifts-layout', 'calendar'))
    await openMyShifts(page)
    await page.getByRole('button', { name: 'Previous month' }).click()
    await expect(day(page, past)).toHaveAccessibleName(/Teo Marsh/)
    await expect(day(page, draftDay)).toHaveAccessibleName(/no shift$/)
  })

  test('tapping a day lists its shifts in full', async ({ page, isMobile }, testInfo) => {
    await page.addInitScript(() => localStorage.setItem('backroom.my-shifts-layout', 'calendar'))
    await openMyShifts(page)
    if (isMobile) {
      await expect(day(page, TODAY).getByTestId('day-mark')).toBeVisible()
      const box = await day(page, TODAY).boundingBox()
      expect(box?.height, 'a day is a 44 px target').toBeGreaterThanOrEqual(44)
      expect(box?.width, 'a day is a 44 px target').toBeGreaterThanOrEqual(44)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    }
    await day(page, TODAY).click()
    await expect(day(page, TODAY)).toHaveAttribute('aria-pressed', 'true')
    const detail = page.getByTestId('calendar-day')
    await expect(detail.getByRole('heading', { name: formatDate(TODAY, 'full') })).toBeVisible()
    await expect(detail).toContainText(formatTimeRange(9 * 60, 13 * 60))
    await expect(detail).toContainText('Riverside · Cover the counter')
    await expect(detail).toContainText(formatDuration(4 * 60))
    await page.screenshot({ path: testInfo.outputPath('my-calendar.png'), fullPage: true })
  })

  test('arrow keys and Page Down move between days and months', async ({ page, isMobile }) => {
    test.skip(isMobile, 'keyboard lane')
    await page.addInitScript(() => localStorage.setItem('backroom.my-shifts-layout', 'calendar'))
    await openMyShifts(page)
    await day(page, TODAY).focus()
    await page.keyboard.press('ArrowRight')
    await expect(day(page, addDays(TODAY, 1))).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(day(page, addDays(TODAY, -6))).toBeFocused()
    await page.keyboard.press('PageDown')
    await expect(page.getByRole('heading', { name: formatMonth(addMonths(addDays(TODAY, -6), 1)) })).toBeVisible()
    await expect(calendar(page).locator('button[tabindex="0"]')).toBeFocused()
  })

  test('Home on the first day of the week stays put, and leaves focus alone afterwards', async ({ page, isMobile }) => {
    test.skip(isMobile, 'keyboard lane')
    await page.addInitScript(() => localStorage.setItem('backroom.my-shifts-layout', 'calendar'))
    await openMyShifts(page)
    const weekFirst = weekStartOf(TODAY, demo.business.weekStart)
    await day(page, TODAY).focus()
    await page.keyboard.press('Home')
    await expect(day(page, weekFirst)).toBeFocused()
    await page.keyboard.press('Home')
    await expect(day(page, weekFirst)).toBeFocused()

    const next = page.getByRole('button', { name: 'Next month' })
    await next.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: formatMonth(addMonths(TODAY, 1)) })).toBeVisible()
    await expect(next).toBeFocused()
  })

  test('This month puts focus on today', async ({ page, isMobile }) => {
    test.skip(isMobile, 'keyboard lane')
    await page.addInitScript(() => localStorage.setItem('backroom.my-shifts-layout', 'calendar'))
    await openMyShifts(page)
    await page.getByRole('button', { name: 'Next month' }).focus()
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'This month' }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: formatMonth(TODAY) })).toBeVisible()
    await expect(day(page, TODAY)).toBeFocused()
  })

  test('a month that is still loading says so, never that it has no shifts', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('backroom.my-shifts-layout', 'calendar'))
    await openMyShifts(page)
    await expect(day(page, TODAY)).toHaveAccessibleName(/Teo Marsh/)
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/api/schedule/mine?from=*', async (route) => {
      await held
      await route.continue()
    })

    await page.getByRole('button', { name: 'Next month' }).click()
    await expect(page.getByRole('heading', { name: formatMonth(NEXT_MONTH_DAY) })).toBeVisible()
    await expect(page.getByText('No shifts this month.')).toHaveCount(0)
    await expect(page.getByText('Loading shifts…')).toBeVisible()

    release()
    await expect(day(page, NEXT_MONTH_DAY)).toHaveAccessibleName(/Teo Marsh/)
    await expect(page.getByText('Loading shifts…')).toHaveCount(0)
    await expect(page.getByText('No shifts this month.')).toHaveCount(0)
  })

  test('a tablet shows the time ranges in the grid', async ({ page, isMobile }) => {
    test.skip(isMobile, 'tablet lane runs on the laptop project at a tablet size')
    await page.setViewportSize({ width: 820, height: 1180 })
    await page.addInitScript(() => localStorage.setItem('backroom.my-shifts-layout', 'calendar'))
    await openMyShifts(page)
    await expect(day(page, TODAY)).toContainText(formatTimeRangeShort(9 * 60, 13 * 60))
    await expect(day(page, TODAY).getByTestId('day-mark')).toBeHidden()
  })
})
