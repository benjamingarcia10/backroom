import path from 'node:path'
import type { Page } from '@playwright/test'
import { DATABASE_CLAIMED, DATABASE_CLAIMED_MESSAGE, MISSING_KEY, MISSING_KEY_MESSAGE } from '../src/shared/fingerprint.ts'
import { expect, hasNoHorizontalScroll, test } from './support/test.ts'

const shot = (page: Page, name: string) =>
  process.env.REVIEW_SHOTS ? page.screenshot({ animations: 'disabled', path: path.join('docs', 'review', `b12-${name}.png`), fullPage: true }) : null

/** Answers the app's first request the way a refusing Worker does; the Worker's own refusal is proven by the Worker tests. */
async function refuseBootstrap(page: Page, status: number, code: string, message: string) {
  let asked = 0
  await page.route('**/api/bootstrap', (route) => {
    asked += 1
    return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ error: { code, message } }) })
  })
  return () => asked
}

test.describe('a copy that cannot open its database', () => {
  // The browser logs each refused request; that is the refusal under test.
  test.use({ allowedConsoleErrors: [/status of (409|503)/] })

  test('explains both ways a copy gets here, with the command for a changed key, and does not keep asking', async ({ page, isMobile }) => {
    const asked = await refuseBootstrap(page, 409, DATABASE_CLAIMED, DATABASE_CLAIMED_MESSAGE)
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1, name: 'This copy of Backroom cannot open its data' })).toBeVisible()
    await expect(page.getByText(DATABASE_CLAIMED_MESSAGE)).toBeVisible()

    const newCopy = page.locator('section', { has: page.getByRole('heading', { level: 2, name: 'You have just made this copy' }) })
    await expect(newCopy).toContainText('Give this copy a database of its own')
    await expect(newCopy).toContainText('“A second copy on the same account”')

    const changedKey = page.locator('section', { has: page.getByRole('heading', { level: 2, name: 'This copy was working before' }) })
    await expect(changedKey).toContainText('Your data is safe.')
    await expect(changedKey.locator('code')).toHaveText('npm run setup -- --name <this-copy-name> --new-session-key')
    await expect(changedKey).toContainText('“A new SESSION_KEY”')

    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0)
    expect(await hasNoHorizontalScroll(page)).toBe(true)
    // The first load and the page's own query; a retry would come a second later.
    await page.waitForTimeout(2_500)
    expect(asked()).toBeLessThanOrEqual(2)
    await shot(page, isMobile ? 'database-claimed-phone' : 'database-claimed')
  })

  test('names the missing secret on a copy that has no SESSION_KEY', async ({ page, isMobile }) => {
    await refuseBootstrap(page, 503, MISSING_KEY, MISSING_KEY_MESSAGE)
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1, name: 'This copy of Backroom is not set up yet' })).toBeVisible()
    await expect(page.getByText(MISSING_KEY_MESSAGE)).toBeVisible()
    expect(await hasNoHorizontalScroll(page)).toBe(true)
    await shot(page, isMobile ? 'missing-key-phone' : 'missing-key')
  })
})
