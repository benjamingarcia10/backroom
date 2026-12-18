import { APP_URL } from '../playwright.config.ts'
import { PEOPLE, WEEK, dayOf, gridCell, openWeek, seedWeek, shift, startShift, total } from './support/schedule.ts'
import { expect, resetDatabase, signInAs, sql, test } from './support/test.ts'

test.describe('the shift editor', () => {
  test.use({ startFrom: 'demo', viewer: 'manager' })
  test.afterAll(() => resetDatabase('demo'))

  // Lane 3.
  test('on a phone it is a sheet that follows the finger, closes on a swipe down, and saves', async ({ page, isMobile }, testInfo) => {
    test.skip(!isMobile, 'phone lane')
    await openWeek(page, WEEK, dayOf(1))
    await page.getByRole('button', { name: 'Add shift', exact: true }).click()
    let sheet = page.getByRole('dialog', { name: 'Add a shift' })
    await expect(sheet).toBeVisible()
    await page.waitForTimeout(500)
    await page.screenshot({ path: testInfo.outputPath('sheet-editor.png') })

    const viewport = page.viewportSize()
    const resting = await sheet.boundingBox()
    expect(resting && resting.y + resting.height, 'the sheet rests on the bottom edge').toBeCloseTo(viewport?.height ?? 0, 0)
    const title = await sheet.getByRole('heading', { name: 'Add a shift' }).boundingBox()
    if (!title || !resting) throw new Error('The sheet did not lay out')
    const x = title.x + title.width / 2
    const y = title.y + title.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + 80, { steps: 4 })
    const dragged = await sheet.evaluate((element) => element.getBoundingClientRect().top)
    expect(dragged - resting.y, 'the sheet moves as far as the finger did').toBeCloseTo(80, -1)
    await page.mouse.move(x, y + 420, { steps: 6 })
    await page.mouse.up()
    await expect(sheet).toBeHidden()
    expect(await sql(`SELECT count(*) FROM shift WHERE date = '${dayOf(1)}'`)).toEqual([[0]])

    sheet = await startShift(page, true, 'teo', dayOf(1))
    await sheet.getByRole('button', { name: 'Add shift' }).click()
    await expect(sheet).toBeHidden()
    const added = shift(page, 'Teo Marsh, Tuesday, May 4, 9:00 AM – 1:30 PM, 4 h 30 min')
    await expect(added).toBeVisible()

    await added.click()
    const editing = page.getByRole('dialog', { name: 'Edit shift' })
    await expect(editing.getByLabel('Ends')).toHaveValue('13:30')
    await editing.getByLabel('Ends').fill('15:00')
    await expect(editing.getByTestId('shift-length')).toHaveText('6 h')
    await editing.getByRole('button', { name: 'Save changes' }).click()
    await expect(editing).toBeHidden()
    await expect(shift(page, 'Teo Marsh, Tuesday, May 4, 9:00 AM – 3:00 PM, 6 h')).toBeVisible()
    await expect.poll(() => sql(`SELECT starts, ends, version FROM shift WHERE date = '${dayOf(1)}'`)).toEqual([[540, 900, 2]])
  })

  test('the person picker takes focus on a laptop, but not on a phone, where a focused picker ignores the first tap', async ({ page, isMobile }) => {
    await openWeek(page, WEEK, dayOf(1))
    if (isMobile) await page.getByRole('button', { name: 'Add shift', exact: true }).click()
    else await gridCell(page, 'teo', dayOf(1)).getByRole('button', { name: /^Add a shift for/ }).click()
    const person = page.getByRole('dialog', { name: 'Add a shift' }).getByLabel('Person')
    await expect(person).toBeVisible()
    if (isMobile) await expect(person).not.toBeFocused()
    else await expect(person).toBeFocused()
  })

  // Lane 6.
  test('a shift from 18.00 to 01.00 is seven hours on the day it starts', async ({ page, isMobile }, testInfo) => {
    await openWeek(page, WEEK, dayOf(4))
    const editor = await startShift(page, isMobile, 'jonah', dayOf(4))
    await editor.getByLabel('Starts').fill('18:00')
    await editor.getByLabel('Ends').fill('01:00')
    await expect(editor.getByTestId('shift-length')).toHaveText('7 h, ends the next day')
    await editor.getByRole('button', { name: 'Add shift' }).click()
    await expect(editor).toBeHidden()

    await expect(shift(page, 'Jonah Reed, Friday, May 7, 6:00 PM – 1:00 AM, 7 h, ends the next day')).toBeVisible()
    await expect(total(page, PEOPLE.jonah.id)).toHaveText('7 h')
    if (isMobile) {
      await expect(page.getByTestId('day-total')).toContainText('1 shift · 7 h')
    } else {
      await expect(total(page, dayOf(4)), 'the hours count on the start date').toHaveText('7 h')
      await expect(total(page, dayOf(5))).toHaveText('0 h')
    }
    expect(await sql(`SELECT date, starts, ends FROM shift WHERE person_id = '${PEOPLE.jonah.id}' AND date >= '${WEEK}'`)).toEqual([[dayOf(4), 1080, 60]])
    await page.screenshot({ path: testInfo.outputPath('overnight.png') })
  })

  // Lane 7.
  test("a new end time on a published shift changes the person's weekly total at once", async ({ page }, testInfo) => {
    await seedWeek(WEEK, 'published', [
      { id: 'pub-1', person: 'teo', date: dayOf(0), starts: 540, ends: 1020 },
      { id: 'pub-2', person: 'teo', date: dayOf(2), starts: 540, ends: 780 },
    ])
    await openWeek(page, WEEK, dayOf(0))
    await expect(total(page, PEOPLE.teo.id)).toHaveText('12 h')
    await page.evaluate(() => Object.assign(window, { stayedLoaded: true }))

    await shift(page, /^Teo Marsh, Monday, May 3/).click()
    const editor = page.getByRole('dialog', { name: 'Edit shift' })
    await editor.getByLabel('Ends').fill('18:30')
    await editor.getByRole('button', { name: 'Save changes' }).click()
    await expect(editor).toBeHidden()

    await expect(total(page, PEOPLE.teo.id)).toHaveText('13 h 30 min')
    await expect(shift(page, 'Teo Marsh, Monday, May 3, 9:00 AM – 6:30 PM, 9 h 30 min')).toBeVisible()
    expect(await page.evaluate(() => 'stayedLoaded' in window)).toBe(true)
    await expect.poll(() => sql("SELECT ends, version FROM shift WHERE id = 'pub-1'")).toEqual([[1110, 2]])
    expect(await sql(`SELECT state FROM schedule_week WHERE week_start = '${WEEK}'`), 'the week stays published').toEqual([['published']])
    await page.screenshot({ path: testInfo.outputPath('edit-published.png') })
  })

  test('removing a shift can be undone', async ({ page }) => {
    await seedWeek(WEEK, 'draft', [{ id: 'gone-1', person: 'priya', date: dayOf(0), starts: 540, ends: 1020 }])
    await openWeek(page, WEEK, dayOf(0))
    await shift(page, /^Priya Lark, Monday, May 3/).click()
    await page.getByRole('dialog', { name: 'Edit shift' }).getByRole('button', { name: 'Remove shift' }).click()
    await expect(shift(page, /^Priya Lark, Monday, May 3/)).toHaveCount(0)
    await expect.poll(() => sql(`SELECT count(*) FROM shift WHERE date = '${dayOf(0)}'`)).toEqual([[0]])

    await page.getByRole('region', { name: 'Notifications' }).getByRole('button', { name: 'Undo' }).click()
    await expect(shift(page, 'Priya Lark, Monday, May 3, 9:00 AM – 5:00 PM, 8 h')).toBeVisible()
    await expect.poll(() => sql(`SELECT count(*) FROM shift WHERE person_id = '${PEOPLE.priya.id}' AND date = '${dayOf(0)}'`)).toEqual([[1]])
  })

  test('a missing person and equal times are caught in the form', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'the phone opens the editor with no person chosen')
    await openWeek(page, WEEK, dayOf(0))
    await page.getByRole('button', { name: 'Add shift', exact: true }).click()
    const editor = page.getByRole('dialog', { name: 'Add a shift' })
    await editor.getByLabel('Ends').fill('09:00')
    await editor.getByRole('button', { name: 'Add shift' }).click()
    await expect(editor.getByLabel('Person')).toHaveAccessibleDescription(/Choose a person\./)
    await expect(editor.getByLabel('Ends')).toHaveAccessibleDescription(/End time must differ from start time\./)
    await expect(editor.getByLabel('Person')).toBeFocused()
    expect(await sql(`SELECT count(*) FROM shift WHERE date = '${dayOf(0)}'`)).toEqual([[0]])
  })

  // Lane 9.
  test.describe('two managers on one shift', () => {
    test.use({ allowedConsoleErrors: [/409/] })

    test('the second save is refused with a prompt to reload, and nothing is lost silently', async ({ page, browser, isMobile }, testInfo) => {
      test.skip(isMobile, 'laptop lane')
      await seedWeek(WEEK, 'draft', [{ id: 'both-1', person: 'teo', date: dayOf(0), starts: 540, ends: 1020 }])
      await openWeek(page)
      await shift(page, /^Teo Marsh, Monday, May 3/).click()
      const mine = page.getByRole('dialog', { name: 'Edit shift' })
      await expect(mine.getByLabel('Starts')).toHaveValue('09:00')

      const context = await browser.newContext({ baseURL: APP_URL, viewport: { width: 1440, height: 900 } })
      const other = await context.newPage()
      await signInAs(other, 'owner')
      await openWeek(other)
      await shift(other, /^Teo Marsh, Monday, May 3/).click()
      const theirs = other.getByRole('dialog', { name: 'Edit shift' })
      await theirs.getByLabel('Ends').fill('16:00')
      await theirs.getByRole('button', { name: 'Save changes' }).click()
      await expect(theirs).toBeHidden()
      await context.close()

      // Coming back to the tab refetches the week. The open editor must still answer for the version it was opened with.
      const refetched = page.waitForResponse((response) => response.url().includes('/api/schedule/week') && response.url().includes(WEEK))
      await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
      await refetched
      await expect(total(page, PEOPLE.teo.id)).toHaveText('7 h')

      await mine.getByLabel('Starts').fill('10:00')
      await mine.getByRole('button', { name: 'Save changes' }).click()
      const refusal = mine.getByRole('alert').filter({ hasText: 'Someone else changed this shift' })
      await expect(refusal).toContainText('Reload to see the latest, then make your change again.')
      await expect(mine, 'the editor stays open').toBeVisible()
      await expect(mine.getByLabel('Starts'), 'what was typed is still there').toHaveValue('10:00')
      expect(await sql("SELECT starts, ends, version FROM shift WHERE id = 'both-1'"), "the first manager's change stands").toEqual([[540, 960, 2]])
      await page.screenshot({ path: testInfo.outputPath('conflict.png') })

      await refusal.getByRole('button', { name: 'Reload' }).click()
      await expect(mine).toBeHidden()
      await expect(shift(page, 'Teo Marsh, Monday, May 3, 9:00 AM – 4:00 PM, 7 h')).toBeVisible()
      await expect(total(page, PEOPLE.teo.id)).toHaveText('7 h')
    })
  })
})
