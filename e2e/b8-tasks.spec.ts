import { formatDate, weekdayOf, weekStartOf, addDays } from '../src/shared/time.ts'
import { openWeek, PEOPLE, shift } from './support/schedule.ts'
import { morningOf, runCron, scheduleToday, TODAY } from './support/tasks.ts'
import { APP_URL, expect, resetDatabase, shellReady, signInAs, sql, test } from './support/test.ts'

/** The latest Monday before today, so the cron can be run for it and the Tuesday after without moving past now. */
function lastMonday(): string {
  let date = addDays(TODAY, -1)
  while (weekdayOf(date) !== 1) date = addDays(date, -1)
  return date
}

test.describe('tasks', () => {
  test.use({ startFrom: 'demo', viewer: 'manager' })
  test.afterAll(() => resetDatabase('demo'))

  // Lane 4.
  test('a manager puts two tasks on a shift, staff complete one, and the manager sees who and when', async ({ page, browser, isMobile }, testInfo) => {
    const shiftId = await scheduleToday('teo')
    await openWeek(page, weekStartOf(TODAY, 1), TODAY)
    await shift(page, new RegExp(`^Teo Marsh, ${formatDate(TODAY, 'full')}`)).first().click()
    const editor = page.getByRole('dialog', { name: 'Edit shift' })
    const added = editor.getByRole('list', { name: 'Tasks for this shift' }).getByRole('listitem')
    for (const title of ['Unpack the delivery', 'Restock the card rack']) {
      await editor.getByLabel('New task for this shift').fill(title)
      await editor.getByRole('button', { name: 'Add task' }).click()
      await expect(added.filter({ hasText: title })).toHaveCount(1)
      await expect(editor.getByLabel('New task for this shift')).toHaveValue('')
    }
    await expect(editor, 'adding a task does not close or save the shift').toBeVisible()
    await editor.getByRole('button', { name: 'Cancel' }).click()
    expect(await sql(`SELECT title FROM task WHERE shift_id = '${shiftId}' AND id NOT LIKE 'task-demo-%' ORDER BY created_at`)).toEqual([
      ['Unpack the delivery'],
      ['Restock the card rack'],
    ])

    const context = await browser.newContext({ baseURL: APP_URL, viewport: isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 } })
    const staff = await context.newPage()
    await signInAs(staff, 'staff')
    await staff.goto('/')
    await shellReady(staff)
    const mine = staff.getByRole('list', { name: 'Your tasks today' })
    await expect(mine.getByRole('checkbox', { name: 'Restock the card rack' })).toBeVisible()
    await mine.getByRole('checkbox', { name: 'Unpack the delivery' }).check()
    await expect(mine.getByTestId('tick-row').filter({ hasText: 'Unpack the delivery' })).toContainText('Teo Marsh at')
    await context.close()

    await page.goto(`/day/${TODAY}`)
    await shellReady(page)
    const tasks = page.getByRole('list', { name: /^Tasks/ }).first()
    const done = tasks.getByTestId('tick-row').filter({ hasText: 'Unpack the delivery' })
    await expect(done.getByRole('checkbox')).toBeChecked()
    await expect(done).toContainText(/Teo Marsh at \d{1,2}:\d{2}/)
    const open = tasks.getByTestId('tick-row').filter({ hasText: 'Restock the card rack' })
    await expect(open.getByRole('checkbox')).not.toBeChecked()
    await expect(open).toContainText('Teo Marsh’s shift')
    await page.screenshot({ path: testInfo.outputPath('tasks.png'), fullPage: true })
    expect(await sql(`SELECT done_by FROM task WHERE title = 'Unpack the delivery'`)).toEqual([[PEOPLE.teo.id]])
  })

  // Lane 7.
  test('a task that repeats on Mondays appears on Monday and not on Tuesday', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    const monday = lastMonday()
    const tuesday = addDays(monday, 1)
    await page.goto(`/day/${monday}`)
    await shellReady(page)
    await page.getByRole('button', { name: /^Add (a )?task/ }).first().click()
    const sheet = page.getByRole('dialog', { name: 'Add a task' })
    await sheet.getByLabel('What needs doing?').fill('Check the fire extinguishers')
    await sheet.getByRole('switch', { name: 'Repeat every week' }).check()
    await expect(sheet.getByRole('checkbox', { name: 'Monday' })).toBeChecked()
    await sheet.getByRole('button', { name: 'Add repeating task' }).click()
    await expect(sheet).toBeHidden()

    // The clock moves to the Monday, then the Tuesday, as the cron would see them.
    await runCron(morningOf(monday))
    await runCron(morningOf(tuesday))
    await page.reload()
    await expect(page.getByRole('checkbox', { name: 'Check the fire extinguishers' })).toBeVisible()
    await expect(page.getByRole('list', { name: 'Repeating tasks' })).toContainText('Mon')
    await page.screenshot({ path: testInfo.outputPath('recurring.png'), fullPage: true })

    await page.goto(`/day/${tuesday}`)
    await shellReady(page)
    await expect(page.getByRole('heading', { level: 1, name: formatDate(tuesday, 'full') })).toBeVisible()
    await expect(page.getByRole('checkbox', { name: 'Check the fire extinguishers' })).toHaveCount(0)
    expect(await sql(`SELECT date FROM task WHERE title = 'Check the fire extinguishers' AND date <= '${tuesday}'`)).toEqual([[monday]])
  })
})
