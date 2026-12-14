import path from 'node:path'
import { expect, resetDatabase, shellReady, test } from './support/test.ts'

const shot = (name: string) => path.join('docs', 'review', `b7-${name}.png`)

/**
 * Saves the screenshots the operator reviews. It runs only on request. The
 * demo's current pay period holds its published week, and the week after it
 * is a draft, so the manager's view shows both.
 *
 *   REVIEW_SHOTS=1 npm run e2e -- b7-review-shots
 */
test.describe('hours review screenshots', () => {
  test.skip(!process.env.REVIEW_SHOTS, 'set REVIEW_SHOTS=1 to refresh docs/review')
  test.use({ startFrom: 'demo' })
  test.afterAll(() => resetDatabase('demo'))

  test('hours, laptop', async ({ page, isMobile }) => {
    test.skip(isMobile, 'laptop shot')
    await page.goto('/hours')
    await shellReady(page)
    await expect(page.getByTestId('hours-grand-total')).toBeVisible()
    await page.locator('button[aria-expanded]').filter({ hasText: 'Teo Marsh' }).click()
    await page.mouse.move(0, 0)
    await page.screenshot({ animations: 'disabled', path: shot('hours-laptop') })
  })

  test('hours, phone', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'phone shot')
    await page.goto('/hours')
    await shellReady(page)
    await expect(page.getByTestId('hours-grand-total')).toBeVisible()
    await page.locator('summary').filter({ hasText: 'Imani Brook' }).click()
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({ animations: 'disabled', path: shot('hours-phone') })
  })

  test.describe('as staff', () => {
    test.use({ viewer: 'staff' })

    test('my hours, phone', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'phone shot')
      await page.goto('/hours')
      await shellReady(page)
      await expect(page.getByRole('list', { name: 'Your shifts in this pay period' })).toBeVisible()
      await page.screenshot({ animations: 'disabled', path: shot('myhours-phone') })
    })
  })
})
