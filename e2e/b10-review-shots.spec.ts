import path from 'node:path'
import { expect, resetDatabase, shellReady, signInAs, test } from './support/test.ts'

const shot = (name: string) => path.join('docs', 'review', `b10-${name}.png`)

/**
 * Saves the screenshots the operator reviews. It runs only on request.
 *
 *   REVIEW_SHOTS=1 npm run e2e -- b10-review-shots
 */
test.describe('review screenshots', () => {
  test.skip(!process.env.REVIEW_SHOTS, 'set REVIEW_SHOTS=1 to refresh docs/review')
  test.use({ startFrom: 'demo' })
  test.afterAll(() => resetDatabase('demo'))

  test('announcements', async ({ page, isMobile }, testInfo) => {
    // A manager on the laptop shows the reader counts, and staff on the phone show the unread state.
    if (isMobile) await signInAs(page, 'staff')
    else await signInAs(page, 'manager')
    await page.goto('/announcements')
    await shellReady(page)
    await expect(page.getByTestId('announcement').first()).toBeVisible()
    await page.screenshot({ path: shot(`announcements-${testInfo.project.name}`) })
  })

  test('handbook', async ({ page }, testInfo) => {
    await page.goto('/handbook/hb-demo-opening')
    await shellReady(page)
    await expect(page.getByRole('article')).toContainText('Allow 30 minutes')
    await page.screenshot({ path: shot(`handbook-${testInfo.project.name}`) })
  })

  test('handbook editor', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop shot')
    await page.goto('/handbook/hb-demo-returns/edit')
    await shellReady(page)
    await expect(page.getByLabel('Text', { exact: true })).not.toBeEmpty()
    await page.screenshot({ path: shot(`handbook-edit-${testInfo.project.name}`) })
  })
})
