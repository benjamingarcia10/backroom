import { PEOPLE, WEEK, dayOf, openWeek, seedWeek, shift, total } from './support/schedule.ts'
import { expect, resetDatabase, sql, test } from './support/test.ts'

/**
 * Lane 1. The shift edit scenario from B3, lane 7, run again now that the
 * shift editor also carries the shift's tasks. Every assertion is the one B3
 * made, and the shift's task must come through the edit untouched.
 */
test.describe('the B3 shift edit, with tasks on the shift', () => {
  test.use({ startFrom: 'demo', viewer: 'manager' })
  test.afterAll(() => resetDatabase('demo'))

  test("a new end time on a published shift changes the person's weekly total at once", async ({ page }, testInfo) => {
    await seedWeek(WEEK, 'published', [
      { id: 'pub-1', person: 'teo', date: dayOf(0), starts: 540, ends: 1020 },
      { id: 'pub-2', person: 'teo', date: dayOf(2), starts: 540, ends: 780 },
    ])
    await sql(`INSERT INTO task (id, location_id, date, title, shift_id) VALUES ('task-reg', 'loc-demo-main-street', '${dayOf(0)}', 'Unpack the delivery', 'pub-1')`)
    await openWeek(page, WEEK, dayOf(0))
    await expect(total(page, PEOPLE.teo.id)).toHaveText('12 h')
    await page.evaluate(() => Object.assign(window, { stayedLoaded: true }))

    await shift(page, /^Teo Marsh, Monday, May 3/).click()
    const editor = page.getByRole('dialog', { name: 'Edit shift' })
    await expect(editor.getByRole('list', { name: 'Tasks for this shift' })).toContainText('Unpack the delivery')
    await editor.getByLabel('Ends').fill('18:30')
    await editor.getByRole('button', { name: 'Save changes' }).click()
    await expect(editor).toBeHidden()

    await expect(total(page, PEOPLE.teo.id)).toHaveText('13 h 30 min')
    await expect(shift(page, 'Teo Marsh, Monday, May 3, 9:00 AM – 6:30 PM, 9 h 30 min')).toBeVisible()
    expect(await page.evaluate(() => 'stayedLoaded' in window)).toBe(true)
    await expect.poll(() => sql("SELECT ends, version FROM shift WHERE id = 'pub-1'")).toEqual([[1110, 2]])
    expect(await sql(`SELECT state FROM schedule_week WHERE week_start = '${WEEK}'`), 'the week stays published').toEqual([['published']])
    expect(await sql("SELECT shift_id, title FROM task WHERE id = 'task-reg'"), 'the task stays on the shift').toEqual([['pub-1', 'Unpack the delivery']])
    await page.screenshot({ path: testInfo.outputPath('edit-regression.png') })
  })
})
