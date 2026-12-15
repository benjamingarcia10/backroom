import path from 'node:path'
import type { Page } from '@playwright/test'
import { DATABASE_CLAIMED, DATABASE_CLAIMED_MESSAGE } from '../src/shared/fingerprint.ts'
import { expect, hasNoHorizontalScroll, test } from './support/test.ts'

const shot = (page: Page, name: string) =>
  process.env.REVIEW_SHOTS ? page.screenshot({ animations: 'disabled', path: path.join('docs', 'review', `b12-${name}.png`), fullPage: true }) : null

test.describe('a copy bound to another copy’s database', () => {
  // The browser logs each refused request; that is the refusal under test.
  test.use({ allowedConsoleErrors: [/status of 409/] })

  test('shows a plain explanation instead of the app, and does not keep asking', async ({ page, isMobile }) => {
    let asked = 0
    // The Worker's own refusal is proven by the Worker tests; here the page is shown exactly what that refusal sends.
    await page.route('**/api/bootstrap', (route) => {
      asked += 1
      return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: DATABASE_CLAIMED, message: DATABASE_CLAIMED_MESSAGE } }) })
    })
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'This copy of Backroom cannot open its data' })).toBeVisible()
    await expect(page.getByText(DATABASE_CLAIMED_MESSAGE)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0)
    expect(await hasNoHorizontalScroll(page)).toBe(true)
    // The first load and the page's own query; a retry would come a second later.
    await page.waitForTimeout(2_500)
    expect(asked).toBeLessThanOrEqual(2)
    await shot(page, isMobile ? 'database-claimed-phone' : 'database-claimed')
  })
})
