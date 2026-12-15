import type { Browser, Page } from '@playwright/test'
import { APP_URL, expect, resetDatabase, shellReady, signInAs, signInAsEmail, sql, test } from './support/test.ts'

/** A second person on their own device, signed in beside the test's main page. */
async function secondDevice(browser: Browser, email: string): Promise<Page> {
  const context = await browser.newContext({ baseURL: APP_URL })
  const page = await context.newPage()
  await signInAsEmail(page, email)
  return page
}

async function invite(page: Page, name: string, email: string) {
  await page.goto('/people')
  await shellReady(page)
  await page.getByRole('button', { name: 'Invite', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Invite someone' })
  await expect(sheet.getByLabel('Name')).toBeFocused()
  await sheet.getByLabel('Name').fill(name)
  await sheet.getByLabel('Google account email').fill(email)
  await sheet.getByRole('button', { name: 'Add to the team' }).click()
  await expect(sheet).toBeHidden()
}

const row = (page: Page, name: string) => page.getByRole('list', { name: 'Team' }).getByRole('listitem').filter({ hasText: name })

test.describe('people', () => {
  test.use({ startFrom: 'demo' })
  test.afterAll(() => resetDatabase('demo'))

  test('an invited staff member signs in, becomes active, sees staff pages only and is refused manager routes', async ({
    page,
    browser,
    isMobile,
  }, testInfo) => {
    const email = `nova-${testInfo.project.name}@example.com`
    await invite(page, 'Nova Quill', email)
    await expect(row(page, 'Nova Quill')).toContainText('Invited')
    await expect(row(page, 'Nova Quill')).toContainText('Staff')
    await expect(page.getByRole('region', { name: 'Notifications' })).toContainText('Nova Quill is invited.')

    const theirs = await secondDevice(browser, email)
    try {
      await shellReady(theirs)
      await theirs.goto(isMobile ? '/more' : '/')
      const nav = isMobile ? theirs.getByRole('main') : theirs.getByRole('navigation', { name: 'Sections' })
      await expect(nav.getByRole('link', { name: 'Handbook' })).toBeVisible()
      await expect(nav.getByRole('link', { name: 'People' })).toHaveCount(0)
      await expect(nav.getByRole('link', { name: 'Settings' })).toHaveCount(0)

      for (const path of ['/people', '/settings']) {
        await theirs.goto(path)
        await expect(theirs.getByRole('heading', { level: 1, name: 'Page not found' }), path).toBeVisible()
      }
      for (const path of ['/api/people', '/api/settings']) {
        const refused = await theirs.request.get(path)
        expect(refused.status(), path).toBe(403)
      }
      const post = await theirs.request.post('/api/people', {
        headers: { origin: APP_URL },
        data: { displayName: 'Sneaky', email: 'sneaky@example.com', role: 'owner' },
      })
      expect(post.status()).toBe(403)
      expect((await theirs.request.get('/api/workplace')).status()).toBe(200)
    } finally {
      await theirs.context().close()
    }

    await page.reload()
    await expect(row(page, 'Nova Quill')).not.toContainText('Invited')
    expect(await sql(`SELECT state FROM person WHERE email = '${email}'`)).toEqual([['active']])
  })

  test.describe('a refused invite', () => {
    // The browser logs the refused save, which is the point of the test.
    test.use({ allowedConsoleErrors: [/status of 409/] })

    test('the invite form gives each field its own message and refuses someone already on the team', async ({ page }) => {
    await page.goto('/people')
    await shellReady(page)
    await page.getByRole('button', { name: 'Invite', exact: true }).click()
    const sheet = page.getByRole('dialog', { name: 'Invite someone' })

    await sheet.getByLabel('Google account email').fill('not-an-email')
    await sheet.getByRole('button', { name: 'Add to the team' }).click()
    await expect(sheet.getByLabel('Name')).toHaveAccessibleDescription(/Enter their name\./)
    await expect(sheet.getByLabel('Google account email')).toHaveAccessibleDescription(/Enter a full email address/)
    await expect(sheet.getByLabel('Name')).toBeFocused()

    await sheet.getByLabel('Name').fill('Teo Again')
    await sheet.getByLabel('Google account email').fill('STAFF1@example.com')
    await sheet.getByRole('button', { name: 'Add to the team' }).click()
    await expect(sheet.getByLabel('Google account email')).toHaveAccessibleDescription(/already on the team/)
    await expect(sheet.getByLabel('Google account email')).toBeFocused()
    await expect(sheet).toBeVisible()
    })
  })

  test('removing a person signs them out on their other device at once', async ({ page, browser }) => {
    const theirs = await secondDevice(browser, 'staff2@example.com')
    try {
      await shellReady(theirs)
      expect((await theirs.request.get('/api/workplace')).status()).toBe(200)

      await page.goto('/people')
      await shellReady(page)
      await row(page, 'Priya Lark').getByRole('button').click()
      const sheet = page.getByRole('dialog', { name: 'Priya Lark' })
      await sheet.getByRole('button', { name: 'Remove from team' }).click()
      const confirm = page.getByRole('dialog', { name: 'Remove Priya Lark?' })
      await expect(confirm.getByRole('button', { name: 'Keep on team' })).toBeFocused()
      await expect(confirm).toContainText('Their upcoming shifts stay on the schedule until you reassign or remove them')
      await confirm.getByRole('button', { name: 'Remove', exact: true }).click()
      await expect(row(page, 'Priya Lark')).toHaveCount(0)

      const next = await theirs.request.get('/api/workplace')
      expect(next.status()).toBe(401)
      await theirs.goto('/schedule')
      await expect(theirs).toHaveURL(/\/sign-in/)

      await signInAsEmail(theirs, 'staff2@example.com')
      await expect(theirs).toHaveURL(/\/sign-in\?error=not_invited$/)
      expect(await sql("SELECT action FROM audit_event WHERE action = 'person.removed'")).toEqual([['person.removed']])
    } finally {
      await theirs.context().close()
    }
  })

  test.describe('the last owner', () => {
    // The browser logs the refused save, which is the point of the test.
    test.use({ allowedConsoleErrors: [/status of 409/] })

    test('an owner changes a role, and the only owner cannot be demoted', async ({ page }) => {
    await page.goto('/people')
    await shellReady(page)

    await row(page, 'Teo Marsh').getByRole('button').click()
    let sheet = page.getByRole('dialog', { name: 'Teo Marsh' })
    await sheet.getByLabel('Role').selectOption('manager')
    await sheet.getByRole('button', { name: 'Save changes' }).click()
    await expect(sheet).toBeHidden()
    await expect(row(page, 'Teo Marsh')).toContainText('Manager')

    await row(page, 'Rowan Vale').getByRole('button').click()
    sheet = page.getByRole('dialog', { name: 'Rowan Vale' })
    await sheet.getByLabel('Role').selectOption('staff')
    await sheet.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('region', { name: 'Notifications' })).toContainText('A business needs at least one owner.')
    await expect(sheet).toBeVisible()
    expect(await sql("SELECT role FROM person WHERE email = 'owner@example.com'")).toEqual([['owner']])
    })
  })

  test.describe('as a manager', () => {
    test.use({ viewer: null })

    test('invites staff only and cannot open an owner or another manager', async ({ page }) => {
      await signInAs(page, 'manager')
      await page.goto('/people')
      await shellReady(page)
      await expect(row(page, 'Rowan Vale').getByRole('button')).toHaveCount(0)
      await expect(row(page, 'Mei Hollis').getByRole('button')).toHaveCount(1)

      await page.getByRole('button', { name: 'Invite', exact: true }).click()
      const role = page.getByRole('dialog', { name: 'Invite someone' }).getByLabel('Role')
      await expect(role.getByRole('option')).toHaveText(['Staff'])
      await expect(role).toBeDisabled()
    })
  })
})
