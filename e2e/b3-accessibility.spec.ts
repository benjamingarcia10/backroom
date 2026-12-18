import { contrastFailures } from './support/contrast.ts'
import { PEOPLE, WEEK, dayOf, gridCell, openWeek, seedWeek } from './support/schedule.ts'
import { expect, hasNoHorizontalScroll, overflowingElements, resetDatabase, sql, test } from './support/test.ts'

const SHIFTS = [
  { id: 'a11y-1', person: 'teo', date: dayOf(0), starts: 540, ends: 1020 },
  { id: 'a11y-2', person: 'teo', date: dayOf(2), starts: 1080, ends: 60 },
  { id: 'a11y-3', person: 'priya', date: dayOf(0), starts: 495, ends: 780 },
  { id: 'a11y-4', person: 'jonah', date: dayOf(5), starts: 600, ends: 960 },
] as const

const SPOKEN =
  /^(Teo Marsh|Priya Lark|Jonah Reed), (Monday|Wednesday|Saturday), May \d+, \d+:\d\d [AP]M – \d+:\d\d [AP]M, \d+ h( \d+ min)?(, ends the next day)?$/

test.describe('the week grid for a screen reader and a keyboard', () => {
  test.use({ startFrom: 'demo', viewer: 'manager' })
  test.afterAll(() => resetDatabase('demo'))

  // Lane 10.
  test('every shift says its person, day, times and hours', async ({ page, isMobile }, testInfo) => {
    await seedWeek(WEEK, 'published', [...SHIFTS])
    await openWeek(page, WEEK, dayOf(0))

    if (isMobile) {
      const rows = page.getByRole('list', { name: 'Shifts on Monday, May 3' }).getByRole('button')
      await expect(rows).toHaveCount(2)
      for (const row of await rows.all()) await expect(row).toHaveAccessibleName(SPOKEN)
      return
    }

    const grid = page.getByRole('table', { name: 'Schedule for Main Street, Monday, May 3 to Sunday, May 9' })
    await expect(grid).toBeVisible()
    await expect(grid.getByRole('columnheader')).toHaveCount(8)
    await expect(grid.getByRole('columnheader', { name: 'Monday, May 3' })).toBeVisible()
    await expect(grid.getByRole('rowheader', { name: 'Teo Marsh, 15 h this week' })).toBeVisible()

    const chips = grid.locator('[data-shift-id]')
    await expect(chips).toHaveCount(SHIFTS.length)
    for (const chip of await chips.all()) {
      await expect(chip).toHaveRole('button')
      await expect(chip).toHaveAccessibleName(SPOKEN)
    }
    await expect(grid.getByRole('button', { name: 'Teo Marsh, Wednesday, May 5, 6:00 PM – 1:00 AM, 7 h, ends the next day' })).toBeVisible()
    await expect(grid.getByRole('button', { name: 'Priya Lark, Monday, May 3, 8:15 AM – 1:00 PM, 4 h 45 min' })).toBeVisible()
    await expect(grid.getByRole('button', { name: 'Add a shift for Jonah Reed on Tuesday, May 4' })).toBeAttached()

    const tree = await grid.ariaSnapshot()
    expect(tree).toContain('rowheader "Priya Lark, 4 h 45 min this week"')
    expect(tree).toContain('button "Jonah Reed, Saturday, May 8, 10:00 AM – 4:00 PM, 6 h"')
    await testInfo.attach('grid-accessibility-tree', { body: tree, contentType: 'text/plain' })
    await page.screenshot({ path: testInfo.outputPath('grid-a11y.png') })
  })

  test('a shift moves with Alt and the arrow keys, keeps focus, and the move is announced', async ({ page, isMobile }) => {
    test.skip(isMobile, 'the grid is the laptop layout')
    await seedWeek(WEEK, 'draft', [{ id: 'key-1', person: 'teo', date: dayOf(0), starts: 540, ends: 1020 }])
    await openWeek(page)

    await gridCell(page, 'teo', dayOf(0)).locator('[data-shift-id]').focus()
    await page.keyboard.press('Alt+ArrowRight')
    const moved = gridCell(page, 'teo', dayOf(1)).locator('[data-shift-id]')
    await expect(moved).toBeFocused()
    await expect(page.getByText('Moved to Teo Marsh, Tuesday, May 4.')).toBeAttached()

    await page.keyboard.press('Alt+ArrowUp')
    await expect(gridCell(page, 'rowan', dayOf(1)).locator('[data-shift-id]')).toBeFocused()
    await expect.poll(() => sql("SELECT person_id, date, version FROM shift WHERE id = 'key-1'")).toEqual([[PEOPLE.rowan.id, dayOf(1), 3]])

    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog', { name: 'Edit shift' }).getByLabel('Person')).toBeFocused()
  })

  for (const scheme of ['light', 'dark'] as const) {
    test(`text contrast holds in ${scheme} mode, draft and published, editor included`, async ({ page, isMobile }) => {
      await page.emulateMedia({ colorScheme: scheme })
      await sql(
        `INSERT INTO special_day (id, location_id, date, label, opens, closes) VALUES
          ('sd-c', NULL, '${dayOf(6)}', 'Closed for the day', NULL, NULL),
          ('sd-h', NULL, '${dayOf(4)}', 'Short day', 600, 840)`,
      )
      await seedWeek(WEEK, 'draft', [...SHIFTS])
      await openWeek(page, WEEK, dayOf(0))
      expect(await contrastFailures(page), 'draft week').toEqual([])

      await sql(`UPDATE schedule_week SET state = 'published' WHERE week_start = '${WEEK}'`)
      await page.reload()
      await openWeek(page, WEEK, dayOf(0))
      expect(await contrastFailures(page), 'published week').toEqual([])

      await page.getByRole('button', { name: /^Teo Marsh, Monday, May 3/ }).click()
      const person = page.getByRole('dialog', { name: 'Edit shift' }).getByLabel('Person')
      await expect(person).toBeVisible()
      if (!isMobile) await expect(person).toBeFocused()
      if (isMobile) await page.waitForTimeout(400)
      expect(await contrastFailures(page), 'editor').toEqual([])
    })
  }

  test('the phone layout has no horizontal scroll and large targets', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'phone layout')
    await seedWeek(WEEK, 'draft', [...SHIFTS])
    await openWeek(page, WEEK, dayOf(0))
    expect(await hasNoHorizontalScroll(page)).toBe(true)
    expect(await overflowingElements(page)).toEqual([])
    await expect(page.getByTestId('week-grid')).toHaveCount(0)

    const targets = page.locator('nav[aria-label="Days of the week"] button, ul[aria-label^="Shifts on"] button')
    for (const target of await targets.all()) {
      const box = await target.boundingBox()
      expect(box && box.height, 'a finger-sized target').toBeGreaterThanOrEqual(44)
      expect(box && box.width).toBeGreaterThanOrEqual(44)
    }
    for (const name of ['Previous week', 'Next week']) {
      const box = await page.getByRole('button', { name }).boundingBox()
      expect(box && Math.min(box.width, box.height), name).toBeGreaterThanOrEqual(44)
    }
  })
})
