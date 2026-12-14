import path from 'node:path'
import { PEOPLE, WEEK, dayOf, openTimeOff, openWeek, seedTimeOff, seedWeek, startShift } from './support/schedule.ts'
import { expect, resetDatabase, sql, test } from './support/test.ts'

const shot = (name: string) => path.join('docs', 'review', `b4-${name}.png`)
const MORNING = { starts: 540, ends: 810 }
const FULL_DAY = { starts: 540, ends: 1020 }

/** A week with time off, an availability rule and two shifts in conflict, as a manager would meet it. */
async function seedBusyWeek() {
  await seedWeek(WEEK, 'draft', [
    { id: 'shot-1', person: 'rowan', date: dayOf(0), ...FULL_DAY },
    { id: 'shot-2', person: 'imani', date: dayOf(1), ...FULL_DAY },
    { id: 'shot-3', person: 'teo', date: dayOf(0), ...MORNING },
    { id: 'shot-4', person: 'teo', date: dayOf(2), ...MORNING },
    { id: 'shot-5', person: 'priya', date: dayOf(1), starts: 810, ends: 1080 },
    { id: 'shot-6', person: 'priya', date: dayOf(3), starts: 810, ends: 1080 },
    { id: 'shot-7', person: 'jonah', date: dayOf(0), ...MORNING },
    { id: 'shot-8', person: 'jonah', date: dayOf(4), ...FULL_DAY },
  ])
  await seedTimeOff({ id: 'shot-off-1', person: 'teo', firstDay: dayOf(2), lastDay: dayOf(4), state: 'approved' })
  await seedTimeOff({ id: 'shot-off-2', person: 'priya', firstDay: dayOf(5), lastDay: dayOf(5), state: 'approved' })
  await sql(
    `INSERT INTO availability_rule (person_id, weekday, kind, starts, ends) VALUES ('${PEOPLE.jonah.id}', 1, 'unavailable', NULL, NULL), ('${PEOPLE.priya.id}', 3, 'window', 720, 1080)`,
  )
}

/**
 * Saves the screenshots the operator reviews. It runs only on request.
 *
 *   REVIEW_SHOTS=1 npm run e2e -- b4-review-shots
 */
test.describe('time off and conflicts review screenshots', () => {
  test.skip(!process.env.REVIEW_SHOTS, 'set REVIEW_SHOTS=1 to refresh docs/review')
  test.use({ startFrom: 'demo', viewer: 'manager', allowedConsoleErrors: [/status of 409/] })
  test.afterAll(() => resetDatabase('demo'))

  test('approval queue', async ({ page, isMobile }) => {
    test.skip(isMobile, 'laptop shot')
    await seedWeek(WEEK, 'published', [{ id: 'shot-1', person: 'teo', date: dayOf(2), ...MORNING }])
    await seedTimeOff({ id: 'shot-req-1', person: 'teo', firstDay: dayOf(1), lastDay: dayOf(3), state: 'requested', note: 'Family visit' })
    await seedTimeOff({ id: 'shot-req-2', person: 'jonah', firstDay: dayOf(8), lastDay: dayOf(8), state: 'requested' })
    await seedTimeOff({ id: 'shot-req-3', person: 'priya', firstDay: dayOf(10), lastDay: dayOf(11), state: 'approved' })
    await openTimeOff(page, 'approvals')
    await expect(page.getByTestId('pending-request')).toHaveCount(2)
    await page.screenshot({ path: shot('approvals-laptop'), fullPage: true })
  })

  test('conflict in the grid and the editor', async ({ page, isMobile }) => {
    await seedBusyWeek()
    await openWeek(page, WEEK, dayOf(2))
    await expect(page.locator('[data-conflict]').first()).toBeVisible()
    if (isMobile) {
      await page.screenshot({ path: shot('conflict-phone-day'), fullPage: true })
      const editor = await startShift(page, true, 'priya', dayOf(5))
      await editor.getByRole('button', { name: 'Add shift' }).click()
      await expect(editor.getByTestId('conflict-notice')).toBeVisible()
      await page.waitForTimeout(500)
      await page.screenshot({ path: shot('conflict-phone') })
    } else {
      await page.screenshot({ path: shot('conflict-grid-laptop') })
      const editor = await startShift(page, false, 'priya', dayOf(5))
      await editor.getByRole('button', { name: 'Add shift' }).click()
      await expect(editor.getByTestId('conflict-notice')).toBeVisible()
      await page.waitForTimeout(400)
      await page.screenshot({ path: shot('conflict-laptop') })
    }
  })

  test.describe('as staff', () => {
    test.use({ viewer: 'staff' })

    test('my requests', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'phone shot')
      await seedTimeOff({ id: 'shot-a', person: 'teo', firstDay: dayOf(1), lastDay: dayOf(3), state: 'requested', note: 'Family visit' })
      await seedTimeOff({ id: 'shot-b', person: 'teo', firstDay: dayOf(14), lastDay: dayOf(14), state: 'approved' })
      await seedTimeOff({ id: 'shot-c', person: 'teo', firstDay: dayOf(30), lastDay: dayOf(34), state: 'declined' })
      await sql("UPDATE time_off SET decision_note = 'We are short that week.', created_at = '2026-01-01T00:00:00.000Z' WHERE id = 'shot-c'")
      await sql("UPDATE time_off SET created_at = '2026-02-01T00:00:00.000Z' WHERE id = 'shot-b'")
      await openTimeOff(page, 'mine')
      await expect(page.getByTestId('request')).toHaveCount(3)
      await page.screenshot({ path: shot('timeoff-phone'), fullPage: true })

      await page.getByRole('button', { name: 'Request time off' }).click()
      const form = page.getByRole('dialog', { name: 'Request time off' })
      await form.getByLabel('First day').fill(dayOf(21))
      await form.getByLabel('Last day').fill(dayOf(22))
      await page.waitForTimeout(500)
      await page.screenshot({ path: shot('timeoff-request-phone') })
    })

    test('availability', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'phone shot')
      await sql(
        `INSERT INTO availability_rule (person_id, weekday, kind, starts, ends) VALUES ('${PEOPLE.teo.id}', 0, 'unavailable', NULL, NULL), ('${PEOPLE.teo.id}', 5, 'window', 1020, 90)`,
      )
      await openTimeOff(page, 'availability')
      await expect(page.getByRole('form', { name: 'Your availability' })).toBeVisible()
      await page.screenshot({ path: shot('availability-phone'), fullPage: true })
    })
  })
})
