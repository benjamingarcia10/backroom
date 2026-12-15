import path from 'node:path'
import type { Page } from '@playwright/test'
import { DATABASE_CLAIMED, DATABASE_CLAIMED_MESSAGE } from '../src/shared/fingerprint.ts'
import { NOT_CONFIGURED, notConfiguredMessage } from '../src/shared/keys.ts'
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

  test('asks first whether the copy is new, keeps the key command to a copy whose key was changed, and does not keep asking', async ({ page, isMobile }) => {
    const asked = await refuseBootstrap(page, 409, DATABASE_CLAIMED, 'Text from the server that the page must not show.')
    await page.goto('/')
    const heading = page.getByRole('heading', { level: 1, name: 'This copy of Backroom cannot open its database' })
    await expect(heading).toBeVisible()
    await expect(page.getByRole('main')).not.toContainText(/belongs to another/i)
    await expect(page.getByText(DATABASE_CLAIMED_MESSAGE)).toBeVisible()
    await expect(page.getByText('Text from the server')).toHaveCount(0)

    const question = page.getByText('Did you just set this copy up?')
    const newCopy = page.locator('section', { has: page.getByRole('heading', { level: 2, name: 'Yes, this copy is new' }) })
    const changedKey = page.locator('section', { has: page.getByRole('heading', { level: 2, name: 'No, it was working and then its SESSION_KEY was changed' }) })
    const tops = await Promise.all([heading, question, newCopy, changedKey].map(async (each) => (await each.boundingBox())?.y ?? -1))
    expect(tops).toEqual(tops.toSorted((a, b) => a - b))

    await expect(newCopy).toContainText('Give this copy a database of its own')
    await expect(newCopy).toContainText('To delete the Worker: in the Cloudflare dashboard open Workers & Pages')
    await expect(newCopy).toContainText('Leave everything under D1 databases as it is.')
    await expect(newCopy).toContainText('Do not run the command further down')
    await expect(newCopy).toContainText('“A second copy on the same account”')
    await expect(newCopy.locator('code')).toHaveCount(0)

    await expect(changedKey).toContainText('Only this case.')
    await expect(changedKey.locator('code')).toHaveText('npm run setup -- --name <this-copy-name> --new-session-key')
    await expect(changedKey).toContainText('It reads from Cloudflare which database this copy uses')
    await expect(changedKey).toContainText('“A new SESSION_KEY”')

    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0)
    expect(await hasNoHorizontalScroll(page)).toBe(true)
    // The first load and the page's own query; a retry would come a second later.
    await page.waitForTimeout(2_500)
    expect(asked()).toBeLessThanOrEqual(2)
    await shot(page, isMobile ? 'database-claimed-phone' : 'database-claimed')
  })

  test('names only the key the Worker refused, where to set it, and warns a working copy off changing SESSION_KEY', async ({ page, isMobile }) => {
    const message = notConfiguredMessage({ secret: 'TOKEN_KEY', problem: 'short' })
    await refuseBootstrap(page, 503, NOT_CONFIGURED, message)
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1, name: 'This copy of Backroom is not set up yet' })).toBeVisible()
    await expect(page.getByText(message)).toBeVisible()
    await expect(page.getByRole('main')).not.toContainText('SESSION_KEY and TOKEN_KEY')
    await expect(page.getByRole('main')).toContainText('Variables and Secrets')
    await expect(page.getByRole('main')).toContainText('npm run setup keeps the keys a Worker has')
    await expect(page.getByRole('main')).toContainText('If this copy was working before, do not change SESSION_KEY')
    await expect(page.getByRole('main').locator('code')).toHaveText('npm run setup -- --name <this-copy-name> --new-session-key')
    expect(await hasNoHorizontalScroll(page)).toBe(true)
    await shot(page, isMobile ? 'missing-key-phone' : 'missing-key')
  })
})
