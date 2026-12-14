import type { Page } from '@playwright/test'
import { formatDuration } from '../src/shared/time.ts'
import { MAIN_STREET, PEOPLE, WEEK, dayOf, gridCell, openWeek, seedWeek, shift, startShift, total, type PersonKey } from './support/schedule.ts'
import { expect, resetDatabase, signInAs, signOut, sql, test } from './support/test.ts'

const toast = (page: Page, text: string | RegExp) => page.getByRole('region', { name: 'Notifications' }).getByText(text).last()

test.describe('building a week', () => {
  test.use({ startFrom: 'demo', viewer: 'manager' })
  test.afterAll(() => resetDatabase('demo'))

  // Lane 1. Trunk had no schedule to compare with, so this gates the behaviour itself.
  test('a manager fills seven days for four people from templates, publishes, and each person sees their shifts', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'the week grid is the laptop layout')
    test.setTimeout(120_000)
    const plan: Array<[PersonKey, string]> = [
      ['teo', 'Morning'],
      ['priya', 'Afternoon'],
      ['jonah', 'Full day'],
      ['imani', 'Morning'],
    ]
    await openWeek(page)
    for (const [person, template] of plan) {
      for (let day = 0; day < 7; day++) {
        const editor = await startShift(page, false, person, dayOf(day))
        await editor.getByRole('button', { name: new RegExp(`^${template}`) }).click()
        await editor.getByRole('button', { name: 'Add shift' }).click()
        await expect(editor).toBeHidden()
      }
    }
    await expect(page.locator('[data-shift-id]')).toHaveCount(28)

    for (const [person] of plan) {
      const [[minutes]] = (await sql(
        `SELECT sum(ends - starts) FROM shift WHERE person_id = '${PEOPLE[person].id}' AND date BETWEEN '${WEEK}' AND '${dayOf(6)}'`,
      )) as [[number]]
      await expect(total(page, PEOPLE[person].id), `${person}'s total is the sum of their shifts`).toHaveText(formatDuration(minutes))
    }
    await expect(total(page, PEOPLE.teo.id)).toHaveText('31 h 30 min')
    await expect(total(page, PEOPLE.jonah.id)).toHaveText('56 h')
    await expect(total(page, dayOf(0))).toHaveText('21 h 30 min')
    await expect(total(page, 'week')).toHaveText('150 h 30 min')

    await expect(page.getByTestId('week-state')).toHaveText('Draft')
    await page.getByRole('button', { name: 'Publish' }).click()
    await page.getByRole('dialog', { name: 'Publish this week?' }).getByRole('button', { name: 'Publish' }).click()
    await expect(toast(page, /Week published/)).toBeVisible()
    await expect(page.getByTestId('week-state')).toHaveText('Published')
    await expect(page.getByRole('button', { name: 'Publish' })).toHaveCount(0)
    expect(await sql(`SELECT state FROM schedule_week WHERE location_id = '${MAIN_STREET}' AND week_start = '${WEEK}'`)).toEqual([['published']])
    await page.screenshot({ path: testInfo.outputPath('week-published.png') })

    await signOut(page)
    await signInAs(page, 'staff')
    await page.goto('/schedule')
    await expect(page.getByTestId(`my-total-${WEEK}`)).toHaveText('7 shifts · 31 h 30 min')
    await openWeek(page)
    await expect(page.locator('[data-shift-id]')).toHaveCount(28)
    await expect(page.getByRole('button', { name: /^Add a shift/ })).toHaveCount(0)
  })

  // Lane 2.
  test('clicking an empty cell adds a shift from a template, with its hours, without a reload', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await openWeek(page)
    await page.evaluate(() => Object.assign(window, { stayedLoaded: true }))

    const editor = await startShift(page, false, 'priya', dayOf(2))
    await expect(editor.getByRole('button', { name: /^Morning/ })).toHaveAttribute('aria-pressed', 'true')
    await editor.getByRole('button', { name: /^Afternoon/ }).click()
    await expect(editor.getByTestId('shift-length')).toHaveText('4 h 30 min')
    await editor.getByRole('button', { name: 'Add shift' }).click()
    await expect(editor).toBeHidden()

    const added = gridCell(page, 'priya', dayOf(2)).locator('[data-shift-id]')
    await expect(added).toHaveAccessibleName('Priya Lark, Wednesday, May 5, 1:30 PM – 6:00 PM, 4 h 30 min')
    await expect(added).toContainText('1:30 PM – 6 PM')
    await expect(added).toContainText('4 h 30 min')
    await expect(added).not.toHaveAttribute('data-saving')
    await expect(total(page, PEOPLE.priya.id)).toHaveText('4 h 30 min')
    expect(await page.evaluate(() => 'stayedLoaded' in window)).toBe(true)
    expect(await sql(`SELECT person_id, date, starts, ends, version FROM shift WHERE date = '${dayOf(2)}'`)).toEqual([
      [PEOPLE.priya.id, dayOf(2), 810, 1080, 1],
    ])
    await page.screenshot({ path: testInfo.outputPath('add-shift.png') })
  })

  test('dragging a shift moves it to another person and day', async ({ page, isMobile }) => {
    test.skip(isMobile, 'dragging is for a pointer on the laptop grid')
    await seedWeek(WEEK, 'draft', [{ id: 'shift-drag', person: 'teo', date: dayOf(0), starts: 540, ends: 1020 }])
    await openWeek(page)

    const from = await gridCell(page, 'teo', dayOf(0)).locator('[data-shift-id]').boundingBox()
    const to = await gridCell(page, 'priya', dayOf(3)).boundingBox()
    if (!from || !to) throw new Error('The grid did not lay out')
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + from.width / 2 + 40, from.y + 4, { steps: 4 })
    await expect(page.locator('[data-shift-id][data-dragging]'), 'the shift lifts once it has moved a little').toHaveCount(1)
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 })
    await expect(gridCell(page, 'priya', dayOf(3)), 'the cell under the pointer is marked').toHaveAttribute('data-drop', '')
    await page.mouse.up()

    await expect(gridCell(page, 'priya', dayOf(3)).locator('[data-shift-id]')).toHaveAccessibleName(/^Priya Lark, Thursday, May 6, 9:00 AM – 5:00 PM, 8 h$/)
    await expect(gridCell(page, 'teo', dayOf(0)).locator('[data-shift-id]')).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect.poll(() => sql("SELECT person_id, date, version FROM shift WHERE id = 'shift-drag'")).toEqual([[PEOPLE.priya.id, dayOf(3), 2]])
  })

  test.describe('a move onto a double booking', () => {
    test.use({ allowedConsoleErrors: [/409/] })

    test('asks first, stays where it was when declined, and moves with a conflict mark when confirmed', async ({ page, isMobile }) => {
      await seedWeek(WEEK, 'draft', [
        { id: 'shift-a', person: 'teo', date: dayOf(0), starts: 540, ends: 1020 },
        { id: 'shift-b', person: 'teo', date: dayOf(1), starts: 600, ends: 900 },
      ])
      const reason = 'Teo Marsh already works 10:00 AM – 3:00 PM on Tuesday, May 4.'
      const moved = shift(page, /^Teo Marsh, Monday, May 3, 9:00 AM – 5:00 PM/)

      if (isMobile) {
        await openWeek(page, WEEK, dayOf(0))
        const editor = page.getByRole('dialog', { name: 'Edit shift' })
        const moveToTuesday = async () => {
          await moved.click()
          await editor.getByLabel('Day').selectOption(dayOf(1))
          await editor.getByRole('button', { name: 'Save changes' }).click()
          await expect(editor.getByTestId('conflict-notice')).toContainText('This shift has a conflict. Save it anyway?')
          await expect(editor.getByTestId('conflict-notice')).toContainText(reason)
        }

        await moveToTuesday()
        await editor.getByRole('button', { name: 'Cancel' }).click()
        await expect(editor).toBeHidden()
        await expect(moved).toBeVisible()
        expect(await sql("SELECT date, version FROM shift WHERE id = 'shift-a'")).toEqual([[dayOf(0), 1]])

        await moveToTuesday()
        await editor.getByRole('button', { name: 'Save anyway' }).click()
        await expect(editor).toBeHidden()
        await page.getByRole('navigation', { name: 'Days of the week' }).getByRole('button').nth(1).click()
        await expect(page.locator('[data-conflict]')).toHaveCount(2)
      } else {
        await openWeek(page)
        const ask = page.getByRole('dialog', { name: 'Move this shift anyway?' })
        const dragToTuesday = async () => {
          await gridCell(page, 'teo', dayOf(0)).locator('[data-shift-id]').dragTo(gridCell(page, 'teo', dayOf(1)), { steps: 6 })
          await expect(ask.getByTestId('conflict-notice')).toContainText(reason)
        }

        await dragToTuesday()
        await ask.getByRole('button', { name: 'Leave it' }).click()
        await expect(ask).toBeHidden()
        await expect(gridCell(page, 'teo', dayOf(0)).locator('[data-shift-id]')).toHaveCount(1)
        await expect(gridCell(page, 'teo', dayOf(1)).locator('[data-shift-id]')).toHaveCount(1)
        expect(await sql("SELECT date, version FROM shift WHERE id = 'shift-a'")).toEqual([[dayOf(0), 1]])

        await dragToTuesday()
        await ask.getByRole('button', { name: 'Save anyway' }).click()
        await expect(ask).toBeHidden()
        await expect(gridCell(page, 'teo', dayOf(0)).locator('[data-shift-id]')).toHaveCount(0)
        await expect(gridCell(page, 'teo', dayOf(1)).locator('[data-conflict]')).toHaveCount(2)
      }
      await expect(shift(page, /^Teo Marsh, Tuesday, May 4, 9:00 AM – 5:00 PM/)).toHaveAccessibleName(/Conflict: Teo Marsh already works 10:00 AM – 3:00 PM on Tuesday, May 4\./)
      await expect.poll(() => sql("SELECT date, version FROM shift WHERE id = 'shift-a'")).toEqual([[dayOf(1), 2]])
    })
  })

  // Lane 4.
  test('copy last week fills an empty week and leaves it a draft', async ({ page, isMobile }, testInfo) => {
    await seedWeek(dayOf(-7), 'published', [
      { id: 'copy-1', person: 'teo', date: dayOf(-7), starts: 540, ends: 810 },
      { id: 'copy-2', person: 'priya', date: dayOf(-6), starts: 810, ends: 1080 },
      { id: 'copy-3', person: 'jonah', date: dayOf(-5), starts: 1080, ends: 60 },
      { id: 'copy-4', person: 'imani', date: dayOf(-3), starts: 540, ends: 1020 },
      { id: 'copy-5', person: 'teo', date: dayOf(-1), starts: 600, ends: 960 },
    ])
    await openWeek(page, WEEK, dayOf(2))
    await page.getByRole('button', { name: 'Copy last week' }).click()
    await expect(toast(page, 'Copied 5 shifts from last week.')).toBeVisible()

    await expect(page.getByTestId('week-state')).toHaveText('Draft')
    await expect(page.getByRole('button', { name: 'Copy last week' })).toHaveCount(0)
    await expect(shift(page, 'Jonah Reed, Wednesday, May 5, 6:00 PM – 1:00 AM, 7 h, ends the next day')).toBeVisible()
    if (!isMobile) await expect(page.locator('[data-shift-id]')).toHaveCount(5)
    await expect(total(page, PEOPLE.teo.id)).toHaveText('10 h 30 min')

    expect(await sql(`SELECT state FROM schedule_week WHERE week_start = '${WEEK}'`)).toEqual([['draft']])
    expect(
      await sql(
        `SELECT person_id, date, starts, ends FROM shift JOIN schedule_week ON schedule_week.id = shift.week_id WHERE week_start = '${WEEK}' ORDER BY date`,
      ),
    ).toEqual([
      [PEOPLE.teo.id, dayOf(0), 540, 810],
      [PEOPLE.priya.id, dayOf(1), 810, 1080],
      [PEOPLE.jonah.id, dayOf(2), 1080, 60],
      [PEOPLE.imani.id, dayOf(4), 540, 1020],
      [PEOPLE.teo.id, dayOf(6), 600, 960],
    ])
    await page.screenshot({ path: testInfo.outputPath('copy-week.png') })
  })
})
