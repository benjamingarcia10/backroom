import type { Page } from '@playwright/test'
import { MODULES } from '../src/shared/modules.ts'
import { addDays } from '../src/shared/time.ts'
import { PEOPLE } from './support/schedule.ts'
import { TODAY } from './support/tasks.ts'
import { expect, resetDatabase, shellReady, signInAs, sql, test } from './support/test.ts'

/** What a tab coming back into view does: the page asks the Worker at once. */
async function comeBack(page: Page) {
  const asked = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/pulse', { timeout: 5000 })
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await asked
}

async function switchOff(module: string) {
  await sql(`UPDATE business SET modules = '${JSON.stringify(MODULES.filter((id) => id !== module))}'`)
}

/** The sections a person can reach: the sidebar on a laptop, the tab bar and the More page on a phone. */
async function sections(page: Page, isMobile: boolean) {
  if (!isMobile) return page.getByRole('navigation', { name: 'Sections' }).filter({ visible: true })
  await page.getByRole('link', { name: /^More/ }).click()
  return page.getByRole('main')
}

test.describe('changes made by someone else', () => {
  test.use({ startFrom: 'demo', viewer: 'staff' })
  test.afterAll(() => resetDatabase('demo'))

  test('a section the owner switches off leaves an open page within the polling interval', async ({ page, isMobile }) => {
    await page.clock.install()
    await page.goto('/')
    await shellReady(page)
    await expect((await sections(page, isMobile)).getByRole('link', { name: 'Handbook' })).toBeVisible()

    await switchOff('handbook')
    await page.clock.fastForward(31_000)
    await expect((await sections(page, isMobile)).getByRole('link', { name: 'Handbook' })).toHaveCount(0)
  })

  test('a person on a page that was switched off is moved to Today, with no error', async ({ page }) => {
    await page.goto('/handbook')
    await shellReady(page)
    await switchOff('handbook')
    await comeBack(page)
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible()
    await expect(page.getByText('Page not found')).toHaveCount(0)
  })

  test.describe('when a request finds its section switched off', () => {
    test.use({ allowedConsoleErrors: [/404/] })

    test('the page moves to Today before the next poll', async ({ page }) => {
      await page.clock.install()
      await page.goto('/handbook')
      await shellReady(page)
      await switchOff('handbook')
      await page.getByRole('main').locator('a[href^="/handbook/"]').first().click()
      await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible()
      await expect(page.getByText('could not load')).toHaveCount(0)
    })
  })
})

test.describe('counts that wait on the viewer', () => {
  test.use({ startFrom: 'demo' })
  test.afterAll(() => resetDatabase('demo'))

  test('a manager sees time off waiting for an answer, and it arrives without a refresh', async ({ page }) => {
    await signInAs(page, 'manager')
    await shellReady(page)
    const [[before = 0] = []] = (await sql(
      "SELECT count(*) FROM time_off t JOIN person p ON p.id = t.person_id WHERE t.state = 'requested' AND p.role = 'staff'",
    )) as number[][]
    await sql(
      `INSERT INTO time_off (id, person_id, first_day, last_day, state) VALUES ('to-e2e-badge', '${PEOPLE.teo.id}', '${addDays(TODAY, 20)}', '${addDays(TODAY, 20)}', 'requested')`,
    )
    await comeBack(page)
    await expect(page.getByTestId('nav-count-time-off').filter({ visible: true })).toHaveText(String(before + 1))
    await expect(page.getByRole('link', { name: new RegExp(`^Time off.*${before + 1} waiting`) }).filter({ visible: true })).toBeVisible()
  })

  test('staff see no time off count', async ({ page }) => {
    await signInAs(page, 'staff')
    await shellReady(page)
    await sql(
      `INSERT INTO time_off (id, person_id, first_day, last_day, state) VALUES ('to-e2e-mine', '${PEOPLE.teo.id}', '${addDays(TODAY, 21)}', '${addDays(TODAY, 21)}', 'requested')`,
    )
    await comeBack(page)
    await expect(page.getByTestId('nav-count-time-off')).toHaveCount(0)
  })

  test('an open feed picks up someone else’s read without a refresh', async ({ page }) => {
    await sql(`INSERT INTO announcement (id, title, body, author_person_id) VALUES ('post-e2e-pulse', 'Fresh counts', 'Body.', 'per-demo-owner')`)
    await sql(`INSERT INTO announcement_ack (announcement_id, person_id) VALUES ('post-e2e-pulse', 'per-demo-owner')`)
    await page.goto('/announcements')
    await shellReady(page)
    const post = page.getByTestId('announcement').filter({ has: page.getByRole('heading', { name: 'Fresh counts' }) })
    await expect(post.getByRole('button', { name: /^Read by 1 of/ })).toBeVisible()
    await sql(`INSERT INTO announcement_ack (announcement_id, person_id) VALUES ('post-e2e-pulse', '${PEOPLE.teo.id}')`)
    await comeBack(page)
    await expect(post.getByRole('button', { name: /^Read by 2 of/ })).toBeVisible()
  })

  test('calendar sync that needs the owner marks Settings, and More on a phone', async ({ page, isMobile }) => {
    await sql(`INSERT INTO calendar_account (id, email, refresh_token, state) VALUES (1, 'shop-calendars@example.com', 'sealed', 'reconnect')`)
    await page.goto('/')
    await shellReady(page)
    if (isMobile) {
      await expect(page.getByTestId('nav-count-more')).toBeVisible()
      await page.getByRole('link', { name: /^More/ }).click()
      await expect(page.getByRole('main').getByTestId('nav-count-settings')).toHaveText('1')
    } else {
      await expect(page.getByTestId('nav-count-settings').filter({ visible: true })).toHaveText('1')
    }
    await expect(page.getByRole('link', { name: /^Settings.*calendar sync needs you/ }).filter({ visible: true })).toBeVisible()
  })
})
