import type { Response } from '@playwright/test'
import { DEMO_BUSINESS, STRANGER_EMAIL, expect, shellReady, signInAsEmail, signInAs, signOut, sql, test } from './support/test.ts'

test.describe('signed out', () => {
  test.use({ viewer: null })

  test('a visit to /schedule lands on the sign-in page and no app data is sent', async ({ page }) => {
    const answers: Response[] = []
    page.on('response', (response) => {
      if (new URL(response.url()).pathname.startsWith('/api/')) answers.push(response)
    })

    await page.goto('/schedule')
    await expect(page).toHaveURL(/\/sign-in\?return=%2Fschedule$/)
    await expect(page.getByTestId('sign-in-name')).toHaveText(DEMO_BUSINESS)
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible()
    await expect(page.getByRole('navigation')).toHaveCount(0)
    await expect(page).toHaveTitle(`Sign in · ${DEMO_BUSINESS}`)

    expect(answers.map((answer) => new URL(answer.url()).pathname)).toEqual(['/api/bootstrap'])
    expect(await answers[0]?.json()).toEqual({ setup: true, businessName: DEMO_BUSINESS, viewer: null, business: null, device: null, version: expect.any(String) })
    for (const path of ['/api/workplace', '/api/people', '/api/settings']) {
      const direct = await page.request.get(path)
      expect(direct.status(), path).toBe(401)
      expect(await direct.json(), path).toEqual({ error: { code: 'signed_out', message: 'Sign in to continue.' } })
    }
  })

  test('signing in returns to the page that was asked for', async ({ page }) => {
    await page.goto('/schedule')
    await expect(page).toHaveURL(/\/sign-in/)
    await page.getByRole('button', { name: 'Continue with Google' }).click()
    await page.getByRole('button', { name: 'staff1@example.com' }).click()
    await expect(page).toHaveURL(/\/schedule$/)
    await shellReady(page)
  })

  test('an email that was never invited gets a clear refusal and no session cookie', async ({ page }) => {
    const before = await sql('SELECT count(*) FROM person')
    await signInAsEmail(page, STRANGER_EMAIL)

    await expect(page).toHaveURL(/\/sign-in\?error=not_invited$/)
    await expect(page.getByRole('alert')).toContainText('That Google account is not on the team.')
    await expect(page.getByRole('alert')).toContainText('Ask a manager to invite that email address')
    expect(await page.context().cookies()).toEqual([])
    expect(await sql('SELECT count(*) FROM person')).toEqual(before)

    await page.goto('/')
    await expect(page).toHaveURL(/\/sign-in$/)
  })

  test('cancelling at Google comes back with a plain explanation', async ({ page }) => {
    await page.goto('/sign-in')
    await page.getByRole('button', { name: 'Continue with Google' }).click()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page).toHaveURL(/\/sign-in\?error=cancelled$/)
    await expect(page.getByRole('alert')).toContainText('Sign-in was cancelled.')
    expect(await page.context().cookies()).toEqual([])
  })

  test('the sign-in page links a privacy policy that loads with no script and no sign-in', async ({ page }) => {
    const signIn = await page.goto('/sign-in')
    const policy = signIn?.headers()['content-security-policy']
    expect(policy, 'the sign-in page carries the page policy').toContain("script-src 'self'")

    const privacy = page.waitForResponse((response) => new URL(response.url()).pathname === '/privacy')
    await page.getByRole('link', { name: 'Privacy' }).click()
    const answer = await privacy
    await expect(page).toHaveURL(/\/privacy$/)
    await expect(page).toHaveTitle('Privacy · Backroom')
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy' })).toBeVisible()
    await expect(page.getByText('including the Limited Use requirements')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Google API Services User Data Policy' })).toHaveAttribute(
      'href',
      'https://developers.google.com/terms/api-services-user-data-policy',
    )
    expect(answer.headers()['content-type']).toMatch(/^text\/html/)
    expect(answer.headers()['content-security-policy'], 'the same page policy as the app').toBe(policy)
    expect(await page.locator('main').evaluate((main) => getComputedStyle(main).maxWidth), 'its stylesheet loaded under the page policy').not.toBe('none')

    const direct = await page.request.get('/privacy')
    expect(direct.status()).toBe(200)
    const html = await direct.text()
    expect(html).toContain('<h1>Privacy</h1>')
    expect(html).toContain("Backroom's use and transfer of information received from Google APIs adheres to the")
  })
})

test.describe('signed in', () => {
  test('the session cookie is out of reach of scripts and of other sites', async ({ page }) => {
    await page.goto('/')
    await shellReady(page)
    const cookies = await page.context().cookies()
    expect(cookies).toHaveLength(1)
    expect(cookies[0]).toMatchObject({ name: 'backroom_session', httpOnly: true, sameSite: 'Lax', path: '/' })
    expect(await page.evaluate(() => document.cookie)).toBe('')

    const crossSite = await page.request.post('/api/auth/sign-out', { headers: { origin: 'https://evil.example' } })
    expect(crossSite.status()).toBe(403)
    await page.reload()
    await shellReady(page)
  })

  test('signing out from the account sheet ends the session', async ({ page }) => {
    await page.goto('/people')
    await shellReady(page)
    await signOut(page)
    await expect(page.getByTestId('sign-in-name')).toHaveText(DEMO_BUSINESS)
    expect((await page.request.get('/api/people')).status()).toBe(401)
    await page.goto('/people')
    await expect(page).toHaveURL(/\/sign-in\?return=%2Fpeople$/)
  })

  test('a signed-in person who opens the sign-in page goes straight to the app', async ({ page }) => {
    await page.goto('/sign-in')
    await shellReady(page)
    await expect(page).toHaveURL(/\/$/)
  })
})

for (const [role, sections] of [
  ['staff', ['Today', 'Schedule', 'Time off', 'Trades', 'Hours', 'Announcements', 'Handbook']],
  ['manager', ['Today', 'Schedule', 'Time off', 'Trades', 'Hours', 'Shift log', 'Announcements', 'Handbook', 'People', 'Devices']],
] as const) {
  test.describe(`as ${role}`, () => {
    test.use({ viewer: null })

    test('the navigation lists only what the role may open', async ({ page, isMobile }) => {
      await signInAs(page, role)
      await shellReady(page)
      if (isMobile) await page.goto('/more')
      const listed = isMobile ? page.getByRole('main').getByRole('link') : page.getByRole('navigation', { name: 'Sections' }).getByRole('link')
      // Announcements carries an unread count after its label.
      const expected = sections.map((name) => (name === 'Announcements' ? /^Announcements/ : name))
      await expect(listed).toHaveText(isMobile ? expected.slice(4) : expected)
    })
  })
}
