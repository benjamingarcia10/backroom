import path from 'node:path'
import { MAIN_STREET } from './support/schedule.ts'
import { OPENING, runCron, scheduleToday, tickedBy, TODAY } from './support/tasks.ts'
import { expect, resetDatabase, shellReady, sql, test } from './support/test.ts'

const shot = (name: string) => path.join('docs', 'review', `b8-${name}.png`)

/**
 * Saves the screenshots the operator reviews. It runs only on request.
 *
 *   REVIEW_SHOTS=1 npm run e2e -- b8-review-shots
 */
test.describe('tasks and checklists review screenshots', () => {
  test.skip(!process.env.REVIEW_SHOTS, 'set REVIEW_SHOTS=1 to refresh docs/review')
  test.use({ startFrom: 'demo' })
  test.afterAll(() => resetDatabase('demo'))

  test.beforeEach(async () => {
    // Every weekday, so the shots do not depend on the day they are taken.
    await sql(`UPDATE checklist_template SET weekdays = 127 WHERE location_id = '${MAIN_STREET}'`)
    await runCron()
    await tickedBy('imani', 'Turn off the alarm and unlock the front door')
    await tickedBy('imani', 'Lights and music on', TODAY, `${TODAY}T15:07:00.000Z`)
  })

  test.describe('as staff', () => {
    test.use({ viewer: 'staff' })

    for (const scheme of ['light', 'dark'] as const) {
      test(`today on a phone, ${scheme}`, async ({ page, isMobile }) => {
        test.skip(!isMobile, 'phone shot')
        await scheduleToday('teo')
        await page.emulateMedia({ colorScheme: scheme })
        await page.goto('/')
        await shellReady(page)
        await expect(page.getByTestId('checklist').first()).toBeVisible()
        await page.getByRole('checkbox', { name: 'Count the float into the till' }).check()
        await page.waitForTimeout(600)
        // A fixed tab bar would land mid-page in a full-page capture, so this is the screen as a phone shows it.
        await page
          .getByRole('heading', { name: 'Your tasks' })
          .evaluate((heading) => window.scrollTo(0, heading.getBoundingClientRect().top + window.scrollY - 96))
        await page.screenshot({ path: shot(scheme === 'light' ? 'today-phone' : 'today-phone-dark') })
      })
    }
  })

  test('today on a laptop, as the owner', async ({ page, isMobile }) => {
    test.skip(isMobile, 'laptop shot')
    await page.goto('/')
    await shellReady(page)
    await expect(page.getByTestId('day-glance')).toBeVisible()
    await page.screenshot({ path: shot('today-laptop'), fullPage: true })
  })

  test('checklist editor', async ({ page, isMobile }) => {
    test.skip(isMobile, 'laptop shot')
    await page.goto('/settings')
    await shellReady(page)
    await page.getByRole('list', { name: 'Checklists' }).getByRole('button', { name: /^Opening/ }).first().click()
    const sheet = page.getByRole('dialog', { name: 'Opening' })
    await expect(sheet.getByRole('list', { name: 'Steps' }).getByRole('listitem')).toHaveCount(6)
    await page.waitForTimeout(500)
    await page.screenshot({ path: shot('template-editor-laptop') })
  })

  test('day view', async ({ page, isMobile }) => {
    test.skip(isMobile, 'laptop shot')
    await sql(`UPDATE task SET done_by = 'per-demo-staff-1', done_at = '${TODAY}T16:20:00.000Z' WHERE id = 'task-demo-price'`)
    expect(await sql(`SELECT count(*) FROM checklist_run WHERE template_id = '${OPENING}'`)).toEqual([[1]])
    await page.goto(`/day/${TODAY}`)
    await shellReady(page)
    await expect(page.getByTestId('day-glance')).toBeVisible()
    await page.screenshot({ path: shot('manager-day-laptop'), fullPage: true })
  })
})
