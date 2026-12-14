import path from 'node:path'
import { expect, resetDatabase, shellReady, test } from './support/test.ts'

const shot = (name: string) => path.join('docs', 'review', `b3-${name}.png`)

/**
 * Saves the screenshots the operator reviews. It runs only on request.
 *
 *   REVIEW_SHOTS=1 npm run e2e -- b3-review-shots
 */
test.describe('schedule review screenshots', () => {
  test.skip(!process.env.REVIEW_SHOTS, 'set REVIEW_SHOTS=1 to refresh docs/review')
  test.use({ startFrom: 'demo' })
  test.afterAll(() => resetDatabase('demo'))

  for (const scheme of ['light', 'dark'] as const) {
    test(`week grid, ${scheme}`, async ({ page, isMobile }) => {
      test.skip(isMobile, 'laptop shot')
      await page.emulateMedia({ colorScheme: scheme })
      await page.goto('/schedule')
      await shellReady(page)
      await expect(page.getByTestId('week-grid').locator('[data-shift-id]').first()).toBeVisible()
      await page.screenshot({ path: shot(scheme === 'light' ? 'week-laptop' : 'week-laptop-dark') })
    })
  }

  test('day list', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'phone shot')
    await page.goto('/schedule')
    await shellReady(page)
    await expect(page.getByRole('navigation', { name: 'Days of the week' })).toBeVisible()
    await page.getByRole('button', { name: /^Monday/ }).click()
    await expect(page.getByRole('list', { name: /^Shifts on Monday/ })).toBeVisible()
    await page.screenshot({ path: shot('day-phone') })
  })

  test('editor sheet', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'phone shot')
    await page.goto('/schedule')
    await shellReady(page)
    await page.getByRole('button', { name: /^Monday/ }).click()
    await page.getByRole('button', { name: 'Add shift' }).click()
    const sheet = page.getByRole('dialog', { name: 'Add a shift' })
    await sheet.getByLabel('Person').selectOption({ label: 'Jonah Reed' })
    await expect(sheet.getByTestId('shift-length')).toHaveText('4 h 30 min')
    await page.waitForTimeout(500)
    await page.screenshot({ path: shot('editor-phone') })
  })

  test.describe('as staff', () => {
    test.use({ viewer: 'staff' })

    test('my shifts', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'phone shot')
      await page.goto('/schedule')
      await shellReady(page)
      await expect(page.getByRole('list', { name: 'This week, your shifts' })).toBeVisible()
      await page.screenshot({ path: shot('myshifts-phone') })
    })
  })
})
