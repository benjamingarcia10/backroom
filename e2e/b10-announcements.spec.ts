import type { Browser, Page } from '@playwright/test'
import { addDays, todayIn } from '../src/shared/time.ts'
import { demo } from '../scripts/fixtures/demo.ts'
import { APP_URL, DEMO_ACCOUNTS, expect, resetDatabase, shellReady, signInAs, signInAsEmail, sql, test } from './support/test.ts'

const posts = (page: Page) => page.getByTestId('announcement')
const post = (page: Page, title: string) => posts(page).filter({ has: page.getByRole('heading', { name: title }) })

async function openFeed(page: Page) {
  await page.goto('/announcements')
  await shellReady(page)
  await expect(posts(page).first()).toBeVisible()
}

async function compose(page: Page, fields: { title: string; body: string; pinned?: boolean; lastDay?: string }) {
  await page.getByRole('button', { name: 'New post' }).click()
  const sheet = page.getByRole('dialog', { name: 'New post' })
  await expect(sheet.getByLabel('Title')).toBeFocused()
  await sheet.getByLabel('Title').fill(fields.title)
  await sheet.getByLabel('Message').fill(fields.body)
  if (fields.pinned) await sheet.getByRole('switch', { name: 'Pin to the top' }).check()
  if (fields.lastDay) await sheet.getByLabel('Last day to show it').fill(fields.lastDay)
  await sheet.getByRole('button', { name: 'Post', exact: true }).click()
  await expect(sheet).toBeHidden()
}

async function asSomeoneElse(browser: Browser, email: string): Promise<Page> {
  const context = await browser.newContext({ baseURL: APP_URL })
  const page = await context.newPage()
  await signInAsEmail(page, email)
  return page
}

const today = () => todayIn(demo.business.timeZone)
const staffName = demo.people.find((person) => person.email === DEMO_ACCOUNTS.staff)?.displayName ?? ''

test.describe('announcements', () => {
  test.use({ startFrom: 'demo' })
  test.afterAll(() => resetDatabase('demo'))

  test('lane 1: staff still see only what their role allows, now with announcements in place', async ({ page, isMobile }, testInfo) => {
    await signInAs(page, 'staff')
    await shellReady(page)
    if (isMobile) await page.goto('/more')
    const nav = isMobile ? page.getByRole('main') : page.getByRole('navigation', { name: 'Sections' })
    await expect(nav.getByRole('link', { name: 'Announcements' })).toBeVisible()
    await expect(nav.getByRole('link', { name: 'Handbook' })).toBeVisible()
    await expect(nav.getByRole('link', { name: 'People' })).toHaveCount(0)
    await expect(nav.getByRole('link', { name: 'Settings' })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('nav-regression.png') })

    await openFeed(page)
    await expect(page.getByRole('button', { name: 'New post' })).toHaveCount(0)
    await expect(page.getByRole('radio', { name: 'Past' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Read by/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Delete post' })).toHaveCount(0)
    for (const path of ['/people', '/settings']) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1, name: 'Page not found' }), path).toBeVisible()
    }
  })

  test('lane 2: a pinned post shows first for every person', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'a laptop lane')
    await openFeed(page)
    await compose(page, { title: 'Stocktake on Sunday', body: 'Everyone in at **8 AM**.\n\n- Bring a pen\n- Wear closed shoes', pinned: true })
    await expect(posts(page).first().getByRole('heading')).toHaveText('Stocktake on Sunday')
    await expect(posts(page).first()).toContainText('Pinned')
    await expect(posts(page).first().locator('strong')).toHaveText('8 AM')
    await page.screenshot({ path: testInfo.outputPath('announce-post.png') })

    for (const role of ['manager', 'staff'] as const) {
      await signInAs(page, role)
      await openFeed(page)
      await expect(posts(page).first().getByRole('heading'), role).toHaveText('Stocktake on Sunday')
    }
  })

  test('lane 3: staff read and acknowledge on a phone, the badge clears and the manager sees the name', async ({ page, browser, isMobile }, testInfo) => {
    test.skip(!isMobile, 'a phone lane')
    await signInAs(page, 'staff')
    await shellReady(page)
    const tabbar = page.getByRole('navigation', { name: 'Sections' })
    // Announcements sits under More on a phone, so More carries the dot.
    await expect(tabbar.getByTestId('nav-count-more')).toBeVisible()
    await tabbar.getByRole('link', { name: /^More/ }).tap()
    const unread = Number(await page.getByTestId('nav-count-announcements').filter({ visible: true }).textContent())
    expect(unread).toBe(3)

    await page.getByRole('main').getByRole('link', { name: /^Announcements/ }).tap()
    await expect(posts(page).first()).toBeVisible()
    for (let left = unread; left > 0; left--) {
      const button = page.getByRole('button', { name: 'Mark as read' }).first()
      await button.tap()
      await expect(page.getByRole('button', { name: 'Mark as read' })).toHaveCount(left - 1)
    }
    await expect(page.getByText('You are up to date.')).toBeVisible()
    await expect(tabbar.getByTestId('nav-count-more')).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('announce-ack-phone.png') })

    await page.reload()
    await shellReady(page)
    await expect(page.getByRole('button', { name: 'Mark as read' })).toHaveCount(0)
    await expect(tabbar.getByTestId('nav-count-more')).toHaveCount(0)

    const manager = await asSomeoneElse(browser, DEMO_ACCOUNTS.manager)
    try {
      await openFeed(manager)
      const holiday = post(manager, 'Holiday hours start next week')
      await holiday.getByRole('button', { name: /^Read by/ }).click()
      const sheet = manager.getByRole('dialog', { name: 'Who has read it' })
      await expect(sheet.getByRole('list', { name: 'Read', exact: true })).toContainText(staffName)
      await expect(sheet.getByRole('list', { name: 'Not read yet' })).not.toContainText(staffName)
    } finally {
      await manager.context().close()
    }
  })

  test('lane 4: a post whose last day was yesterday is gone for staff and under Past for managers', async ({ page, browser }, testInfo) => {
    await signInAs(page, 'manager')
    await openFeed(page)
    await compose(page, { title: 'Yesterday only', body: 'This was for yesterday.', lastDay: addDays(today(), -1) })
    await expect(page.getByRole('region', { name: 'Notifications' })).toContainText('under Past')
    await expect(post(page, 'Yesterday only')).toHaveCount(0)
    await page.getByText('Past (1)').click()
    await expect(post(page, 'Yesterday only')).toBeVisible()
    await expect(post(page, 'Yesterday only')).toContainText('Ended')
    await expect(post(page, 'Yesterday only').getByRole('button', { name: 'Mark as read' })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('announce-expired.png') })

    const staff = await asSomeoneElse(browser, DEMO_ACCOUNTS.staff)
    try {
      await openFeed(staff)
      await expect(post(staff, 'Yesterday only')).toHaveCount(0)
      await expect(staff.getByText(/^Past/)).toHaveCount(0)
      const unread = await staff.request.get('/api/announcements/unread')
      expect(JSON.stringify(await unread.json())).not.toContain('Yesterday only')
    } finally {
      await staff.context().close()
    }
  })

  test.describe('as staff', () => {
    test.use({ viewer: 'staff', allowedConsoleErrors: [/403/] })

    test('lane 9: posting through the API is refused with 403', async ({ page }, testInfo) => {
      await openFeed(page)
      const status = await page.evaluate(async () => {
        const response = await fetch('/api/announcements', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Free pizza', body: 'Not really.' }),
        })
        return response.status
      })
      expect(status).toBe(403)
      expect(await sql("SELECT count(*) FROM announcement WHERE title = 'Free pizza'")).toEqual([[0]])
      await page.reload()
      await shellReady(page)
      await expect(post(page, 'Free pizza')).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath('announce-forbidden.png') })
    })
  })

  test('the Today page lists unread posts and the sidebar counts them', async ({ page, isMobile }) => {
    await signInAs(page, 'staff')
    await shellReady(page)
    const card = page.locator('section').filter({ has: page.getByRole('heading', { level: 2, name: 'Announcements' }) })
    await expect(card.getByRole('list', { name: 'Unread announcements' }).getByRole('listitem')).toHaveCount(3)
    if (!isMobile) await expect(page.getByTestId('nav-count-announcements').filter({ visible: true })).toHaveText('3')
    await card.getByRole('link', { name: /Holiday hours/ }).click()
    await expect(page).toHaveURL(/\/announcements$/)
  })
})
