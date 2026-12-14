import type { Page } from '@playwright/test'
import { MAIN_STREET, PEOPLE, WEEK, dayOf, gridCell, openTimeOff, openWeek, seedTimeOff, seedWeek, shift, startShift, total, type PersonKey } from './support/schedule.ts'
import { expect, resetDatabase, sql, test } from './support/test.ts'

const toast = (page: Page, text: string | RegExp) => page.getByRole('region', { name: 'Notifications' }).getByText(text).last()
const shiftCount = async (where = '1') => ((await sql(`SELECT count(*) FROM shift WHERE date BETWEEN '${WEEK}' AND '${dayOf(6)}' AND ${where}`)) as [[number]])[0][0]
const MORNING = { starts: 540, ends: 810 }

test.describe('a clean week', () => {
  test.use({ startFrom: 'demo', viewer: 'manager' })
  test.afterAll(() => resetDatabase('demo'))

  // Lane 1. The publish scenario from B3, with the totals it gave there, and no warning anywhere on the way.
  test('builds and publishes as it did before, with no warning', async ({ page, isMobile }, testInfo) => {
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
        await expect(editor, 'saved on the first press, with nothing to confirm').toBeHidden()
      }
    }
    await expect(page.locator('[data-shift-id]')).toHaveCount(28)
    await expect(total(page, PEOPLE.teo.id)).toHaveText('31 h 30 min')
    await expect(total(page, PEOPLE.jonah.id)).toHaveText('56 h')
    await expect(total(page, dayOf(0))).toHaveText('21 h 30 min')
    await expect(total(page, 'week')).toHaveText('150 h 30 min')
    await expect(page.locator('[data-conflict]')).toHaveCount(0)
    await expect(page.locator('td[data-away]')).toHaveCount(0)

    await page.getByRole('button', { name: 'Publish' }).click()
    const confirm = page.getByRole('dialog', { name: 'Publish this week?' })
    await expect(confirm.getByTestId('publish-conflicts')).toHaveCount(0)
    await confirm.getByRole('button', { name: 'Publish' }).click()
    await expect(toast(page, /Week published/)).toBeVisible()
    await expect(page.getByTestId('week-state')).toHaveText('Published')
    await expect(total(page, 'week')).toHaveText('150 h 30 min')
    await expect(page.locator('[data-conflict]')).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('publish-regression.png') })
  })
})

test.describe('conflicts', () => {
  test.use({ startFrom: 'demo', viewer: 'manager', allowedConsoleErrors: [/status of 409/] })
  test.afterAll(() => resetDatabase('demo'))

  // Lane 4.
  test('a shift on approved time off names the person and the dates, and is saved only after a confirm', async ({ page, isMobile }, testInfo) => {
    await seedTimeOff({ id: 'off-teo', person: 'teo', firstDay: dayOf(1), lastDay: dayOf(2), state: 'approved' })
    await openWeek(page)
    const editor = await startShift(page, isMobile, 'teo', dayOf(1))
    await expect(editor.getByLabel('Person').locator('option:checked')).toHaveText('Teo Marsh (time off)')
    await editor.getByRole('button', { name: 'Add shift' }).click()

    const notice = editor.getByTestId('conflict-notice')
    await expect(notice).toContainText('This shift has a conflict. Save it anyway?')
    await expect(notice).toContainText('Teo Marsh has approved time off, May 4 – 5.')
    await expect(notice).toHaveRole('alert')
    await expect(editor).toBeVisible()
    expect(await shiftCount(), 'nothing is stored until the manager confirms').toBe(0)
    await expect(editor.getByRole('button', { name: 'Add shift' })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('timeoff-conflict.png') })

    await editor.getByRole('button', { name: 'Save anyway' }).click()
    await expect(editor).toBeHidden()
    expect(await shiftCount()).toBe(1)
    const kept = shift(page, /^Teo Marsh, Tuesday, May 4/)
    await expect(kept).toHaveAccessibleName(/Conflict: Teo Marsh has approved time off, May 4 – 5\.$/)
    await expect(page.locator('[data-conflict]')).toHaveCount(1)
    if (isMobile) await expect(page.locator('[data-conflict]')).toContainText('Teo Marsh has approved time off, May 4 – 5.')
    expect(await sql("SELECT json_extract(detail, '$.overrode[0]') FROM audit_event WHERE action = 'shift.created' ORDER BY id DESC LIMIT 1")).toEqual([['time_off']])

    await kept.click()
    const open = page.getByRole('dialog', { name: 'Edit shift' })
    await expect(open.getByTestId('conflict-notice'), 'the reason is there for a touch').toContainText('Teo Marsh has approved time off, May 4 – 5.')
  })

  test('changing the shift after the warning asks again, and a day without a conflict saves at once', async ({ page, isMobile }) => {
    await seedTimeOff({ id: 'off-teo', person: 'teo', firstDay: dayOf(1), lastDay: dayOf(1), state: 'approved' })
    await openWeek(page)
    const editor = await startShift(page, isMobile, 'teo', dayOf(1))
    await editor.getByRole('button', { name: 'Add shift' }).click()
    await expect(editor.getByRole('button', { name: 'Save anyway' })).toBeVisible()
    await editor.getByLabel('Day').selectOption(dayOf(3))
    await expect(editor.getByTestId('conflict-notice')).toHaveCount(0)
    await editor.getByRole('button', { name: 'Add shift' }).click()
    await expect(editor).toBeHidden()
    expect(await shiftCount(`date = '${dayOf(3)}'`)).toBe(1)
    await expect(page.locator('[data-conflict]')).toHaveCount(0)
  })

  // Lane 5.
  test('a second overlapping shift for one person is flagged, and both are marked once it is kept', async ({ page, isMobile }, testInfo) => {
    await seedWeek(WEEK, 'draft', [{ id: 'shift-first', person: 'priya', date: dayOf(0), ...MORNING }])
    await openWeek(page, WEEK, dayOf(0))
    const editor = await startShift(page, isMobile, 'priya', dayOf(0))
    await editor.getByRole('button', { name: /^Full day/ }).click()
    await editor.getByRole('button', { name: 'Add shift' }).click()
    await expect(editor.getByTestId('conflict-notice')).toContainText('Priya Lark already works 9:00 AM – 1:30 PM on Monday, May 3.')
    expect(await shiftCount()).toBe(1)
    await page.screenshot({ path: testInfo.outputPath('double-book.png') })

    await editor.getByRole('button', { name: 'Save anyway' }).click()
    await expect(editor).toBeHidden()
    await expect(page.locator('[data-conflict]')).toHaveCount(2)
    await expect(shift(page, /^Priya Lark, Monday, May 3, 9:00 AM – 1:30 PM/)).toHaveAccessibleName(/Conflict: Priya Lark already works 9:00 AM – 5:00 PM on Monday, May 3\./)
  })

  // Lane 6.
  test('a person set unavailable on Mondays gets a warning that cites the rule on a Monday shift', async ({ page, isMobile }, testInfo) => {
    await openTimeOff(page, 'availability')
    await page.getByLabel('Person').selectOption({ label: PEOPLE.jonah.name })
    const form = page.getByRole('form', { name: 'Availability for Jonah Reed' })
    await form.getByRole('group', { name: 'Monday' }).getByText('Unavailable').click()
    await form.getByRole('button', { name: 'Save availability' }).click()
    await expect(toast(page, 'Availability saved for Jonah Reed.')).toBeVisible()

    await openWeek(page, WEEK, dayOf(0))
    if (!isMobile) await expect(gridCell(page, 'jonah', dayOf(0))).toContainText('Unavailable')
    else await expect(page.getByRole('list', { name: /^Not available/ })).toContainText('Jonah Reed')
    const editor = await startShift(page, isMobile, 'jonah', dayOf(0))
    await editor.getByRole('button', { name: 'Add shift' }).click()
    await expect(editor.getByTestId('conflict-notice')).toContainText('Jonah Reed is not available on Mondays.')
    await page.screenshot({ path: testInfo.outputPath('availability-conflict.png') })
    await editor.getByRole('button', { name: 'Cancel' }).click()
    expect(await shiftCount()).toBe(0)

    const tuesday = await startShift(page, isMobile, 'jonah', dayOf(1))
    await tuesday.getByRole('button', { name: 'Add shift' }).click()
    await expect(tuesday).toBeHidden()
  })

  // Lane 9.
  test('approving time off over a published shift tells the manager which shift, before and after', async ({ page, isMobile }, testInfo) => {
    await seedWeek(WEEK, 'published', [
      { id: 'shift-kept', person: 'teo', date: dayOf(2), ...MORNING },
      { id: 'shift-clear', person: 'teo', date: dayOf(4), ...MORNING },
    ])
    await seedTimeOff({ id: 'off-over', person: 'teo', firstDay: dayOf(1), lastDay: dayOf(3), state: 'requested' })
    await openWeek(page, WEEK, dayOf(2))
    await expect(page.locator('[data-conflict]'), 'a request that is only pending marks nothing').toHaveCount(0)

    await openTimeOff(page, 'approvals')
    const pending = page.getByTestId('pending-request')
    await expect(pending.getByTestId('affected-shifts')).toContainText('Scheduled on these days')
    await expect(pending.getByTestId('affected-shifts').getByRole('listitem')).toHaveText(['Wed, May 5, 9:00 AM – 1:30 PM at Main Street'])
    await pending.getByRole('button', { name: /^Approve/ }).click()
    await expect(toast(page, /Teo Marsh is still scheduled: Wed, May 5, 9:00 AM – 1:30 PM at Main Street\. That shift is marked on the schedule\./)).toBeVisible()
    await expect(page.getByTestId('upcoming-request').getByTestId('affected-shifts')).toContainText('Still scheduled on these days')
    await page.screenshot({ path: testInfo.outputPath('approve-over-shift.png') })

    await openWeek(page, WEEK, dayOf(2))
    await expect(page.locator('[data-conflict]')).toHaveCount(1)
    await expect(shift(page, /^Teo Marsh, Wednesday, May 5/)).toHaveAccessibleName(/Conflict: Teo Marsh has approved time off, May 4 – 6\./)
    if (!isMobile) {
      await expect(gridCell(page, 'teo', dayOf(2)).locator('[data-conflict]')).toHaveAttribute('title', 'Teo Marsh has approved time off, May 4 – 6.')
      await expect(shift(page, /^Teo Marsh, Friday, May 7/)).not.toHaveAttribute('data-conflict')
    }
  })

  test('dragging or stepping a shift onto a day off asks first, and leaves it where it was unless confirmed', async ({ page, isMobile }) => {
    test.skip(isMobile, 'shifts move by drag and by keyboard on a laptop')
    await seedWeek(WEEK, 'draft', [{ id: 'shift-move', person: 'teo', date: dayOf(0), ...MORNING }])
    await seedTimeOff({ id: 'off-teo', person: 'teo', firstDay: dayOf(1), lastDay: dayOf(1), state: 'approved' })
    await openWeek(page)

    const chip = page.locator('[data-shift-id="shift-move"]')
    await chip.focus()
    await page.keyboard.press('Alt+ArrowRight')
    const ask = page.getByRole('dialog', { name: 'Move this shift anyway?' })
    await expect(ask.getByTestId('conflict-notice')).toContainText('Teo Marsh has approved time off on Tuesday, May 4.')
    await expect(ask.getByRole('button', { name: 'Leave it' })).toBeFocused()
    await ask.getByRole('button', { name: 'Leave it' }).click()
    await expect(gridCell(page, 'teo', dayOf(0)).locator('[data-shift-id]')).toHaveCount(1)
    expect(await sql("SELECT date, version FROM shift WHERE id = 'shift-move'")).toEqual([[dayOf(0), 1]])

    const from = await chip.boundingBox()
    const to = await gridCell(page, 'teo', dayOf(1)).boundingBox()
    if (!from || !to) throw new Error('the grid is not on screen')
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 })
    await page.mouse.up()
    await ask.getByRole('button', { name: 'Save anyway' }).click()
    await expect(gridCell(page, 'teo', dayOf(1)).locator('[data-conflict]')).toHaveCount(1)
    expect(await sql("SELECT date, version FROM shift WHERE id = 'shift-move'")).toEqual([[dayOf(1), 2]])
  })

  test('copy last week brings a conflicting shift along, marks it and says so, and publishing mentions it', async ({ page, isMobile }) => {
    test.skip(isMobile, 'laptop lane')
    await seedWeek(WEEK, 'published', [
      { id: 'shift-a', person: 'teo', date: dayOf(0), ...MORNING },
      { id: 'shift-b', person: 'priya', date: dayOf(1), ...MORNING },
    ])
    await seedTimeOff({ id: 'off-next', person: 'teo', firstDay: dayOf(7), lastDay: dayOf(7), state: 'approved' })
    await openWeek(page, dayOf(7))
    await page.getByRole('button', { name: 'Copy last week' }).click()
    await expect(toast(page, 'Copied 2 shifts from last week. 1 has a conflict and is marked in the week.')).toBeVisible()
    await expect(page.locator('[data-shift-id]')).toHaveCount(2)
    await expect(gridCell(page, 'teo', dayOf(7)).locator('[data-conflict]')).toHaveCount(1)
    await page.getByRole('button', { name: 'Publish' }).click()
    await expect(page.getByRole('dialog', { name: 'Publish this week?' }).getByTestId('publish-conflicts')).toHaveText('1 shift has a conflict. They are marked in the week.')
  })
})

test.describe('one tab, two changes to a shift', () => {
  test.use({ startFrom: 'demo', viewer: 'manager' })
  test.afterAll(() => resetDatabase('demo'))

  test('a shift removed while its own move is still on the way is removed, not refused as stale', async ({ page, isMobile }) => {
    test.skip(isMobile, 'the keyboard move is a laptop action')
    await seedWeek(WEEK, 'draft', [{ id: 'shift-busy', person: 'teo', date: dayOf(0), ...MORNING }])
    await openWeek(page)
    await page.route('**/api/schedule/shifts/shift-busy', async (route) => {
      if (route.request().method() === 'PUT') await new Promise((resolve) => setTimeout(resolve, 700))
      await route.continue()
    })
    const chip = page.locator('[data-shift-id="shift-busy"]')
    await chip.focus()
    await page.keyboard.press('Alt+ArrowRight')
    await expect(gridCell(page, 'teo', dayOf(1)).locator('[data-shift-id]')).toHaveCount(1)
    // The move has not been answered yet, so the editor opens on the version the move started from.
    await chip.click()
    await page.getByRole('dialog', { name: 'Edit shift' }).getByRole('button', { name: 'Remove shift' }).click()
    await expect(toast(page, 'Shift removed.')).toBeVisible()
    await expect(page.locator('[data-shift-id]')).toHaveCount(0)
    await expect.poll(() => sql(`SELECT count(*) FROM shift WHERE week_id = '${MAIN_STREET}_${WEEK}'`)).toEqual([[0]])
    expect(await sql("SELECT action FROM audit_event WHERE entity_id = 'shift-busy' ORDER BY id")).toEqual([['shift.updated'], ['shift.removed']])
  })
})
