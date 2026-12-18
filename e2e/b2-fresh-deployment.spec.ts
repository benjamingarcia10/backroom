import {
  DEMO_ACCOUNTS,
  OWNER_EMAIL,
  expect,
  hasNoHorizontalScroll,
  overflowingElements,
  resetDatabase,
  signInAsEmail,
  sql,
  test,
} from './support/test.ts'
import { answerBusinessStep, completeWizard, continueButton, expectStep } from './support/wizard.ts'

/** A deployment nobody has set up. Every test here starts from an empty database and signed out. */
test.describe('a fresh deployment', () => {
  test.use({ viewer: null, startFrom: 'empty' })
  test.afterAll(() => resetDatabase('demo'))

  test('shows the product name on the sign-in page, because no business has a name yet', async ({ page }) => {
    await page.goto('/')
    await expect(page).toHaveURL(/\/sign-in$/)
    await expect(page.getByTestId('sign-in-name')).toHaveText('Backroom')
    await expect(page.getByText('Sign in with the owner’s Google account to set up your business.')).toBeVisible()
  })

  test('refuses setup to an account that is not OWNER_EMAIL and writes no row', async ({ page }) => {
    await signInAsEmail(page, DEMO_ACCOUNTS.manager)

    await expect(page).toHaveURL(/\/sign-in\?error=not_owner$/)
    await expect(page.getByRole('alert')).toContainText('Only the owner named when it was deployed can set it up.')
    expect(await page.context().cookies()).toEqual([])

    await page.goto('/setup')
    await expect(page).toHaveURL(/\/sign-in$/)

    const refused = await page.request.post('/api/setup', { data: {}, headers: { origin: new URL(page.url()).origin } })
    expect(refused.status()).toBe(401)
    for (const table of ['person', 'session', 'business', 'location', 'audit_event']) {
      expect(await sql(`SELECT count(*) FROM ${table}`), table).toEqual([[0]])
    }
  })

  test('takes the owner through the wizard with two locations and lands on a home page that shows them', async ({
    page,
    isMobile,
  }) => {
    await signInAsEmail(page, OWNER_EMAIL)

    await completeWizard(page, { ownerName: 'Rowan Vale', businessName: 'Juniper Supply', locations: ['Harbor Road', 'Mill Lane'] }, async (step) => {
      expect(await hasNoHorizontalScroll(page), `step ${step} has no sideways scroll`).toBe(true)
      expect(await overflowingElements(page), `step ${step} keeps everything on screen`).toEqual([])
      if (step === 4) {
        const afternoon = page.getByRole('region', { name: 'Afternoon' })
        for (const day of ['Saturday', 'Sunday']) {
          await afternoon.locator('label', { has: page.getByRole('checkbox', { name: day, exact: true }) }).click()
          await expect(afternoon.getByRole('checkbox', { name: day, exact: true })).not.toBeChecked()
        }
      }
      if (!isMobile) return

      // iOS zooms the page when a focused control has text under 16px, and never zooms back.
      const small = await page.locator('input:visible, select:visible, textarea:visible').evaluateAll((controls) =>
        controls.filter((control) => Number.parseFloat(getComputedStyle(control).fontSize) < 16).map((control) => control.getAttribute('name')),
      )
      expect(small, `step ${step} has no control that would zoom the page`).toEqual([])
      const viewport = page.locator('meta[name="viewport"]')
      await expect(viewport).not.toHaveAttribute('content', /user-scalable|maximum-scale/)
      const forward = await continueButton(page).or(page.getByRole('button', { name: 'Finish setup' })).boundingBox()
      expect(forward?.height, `step ${step} has a forward button a thumb can hit`).toBeGreaterThanOrEqual(44)
      expect(forward && forward.y + forward.height, `step ${step} keeps the forward button on screen`).toBeLessThanOrEqual(
        page.viewportSize()?.height ?? 0,
      )
    })

    await expect(page.getByTestId('business-name').filter({ visible: true })).toHaveText('Juniper Supply')
    const open = page.getByRole('list', { name: 'Locations' })
    await expect(open.getByText('Harbor Road')).toBeVisible()
    await expect(open.getByText('Mill Lane')).toBeVisible()
    await expect(page).toHaveTitle('Today · Juniper Supply')
    await expect(page.getByRole('region', { name: 'Notifications' }).getByText('Juniper Supply is set up.')).toBeVisible()

    await page.goto('/setup')
    await expect(page, 'the wizard is gone once setup is done').toHaveURL(/\/$/)
    expect(await sql("SELECT action FROM audit_event WHERE action = 'business.set_up'")).toEqual([['business.set_up']])
    expect(await sql('SELECT name, weekdays FROM shift_template ORDER BY position'), 'the afternoon shift is for weekdays only').toEqual([
      ['Morning', 127],
      ['Afternoon', 62],
    ])
  })

  test('starts with the browser time zone, a Monday week and two-weekly pay, and keeps answers across a reload', async ({
    page,
  }) => {
    await signInAsEmail(page, OWNER_EMAIL)
    await expect(page).toHaveURL(/\/setup$/)

    const browserZone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
    await expect(page.getByLabel('Time zone')).toHaveValue(browserZone)
    await expect(page.getByLabel('Week starts on')).toHaveValue('1')

    await answerBusinessStep(page, { ownerName: 'Rowan Vale', businessName: 'Juniper Supply' })
    await expect(page.getByRole('radio', { name: /Every two weeks/ })).toBeChecked()
    await expect(page.getByLabel('First day of a pay period')).not.toHaveValue('')
    await expect(page.getByTestId('pay-period-preview')).toContainText('The current pay period is')
    await page.getByRole('radio', { name: /Every month/ }).check()
    await expect(page.getByLabel('First day of a pay period')).toHaveCount(0)

    await page.reload()
    await expect(page.getByLabel('Business name')).toHaveValue('Juniper Supply')
    await continueButton(page).click()
    await expect(page.getByRole('radio', { name: /Every month/ })).toBeChecked()

    await page.getByRole('button', { name: 'Back' }).click()
    await expectStep(page, 1, 'Tell us about your business')
    await expect(page.getByLabel('Your name')).toHaveValue('Rowan Vale')
  })

  test('gives each wrong field its own message and moves focus to the first one', async ({ page }) => {
    await signInAsEmail(page, OWNER_EMAIL)
    await expect(page).toHaveURL(/\/setup$/)

    await page.getByLabel('Your name').fill('')
    await page.getByLabel('Business name').fill('   ')
    await continueButton(page).click()

    await expect(page.getByTestId('setup-progress')).toHaveText('Step 1 of 5')
    await expect(page.getByLabel('Your name')).toHaveAccessibleDescription(/Enter your name\./)
    await expect(page.getByLabel('Business name')).toHaveAccessibleDescription(/Enter the name of your business\./)
    await expect(page.getByLabel('Time zone')).not.toHaveAttribute('aria-invalid', 'true')
    await expect(page.getByLabel('Your name')).toBeFocused()

    await page.getByLabel('Your name').fill('R')
    await expect(page.getByLabel('Your name'), 'the message goes as soon as the field is touched').not.toHaveAttribute('aria-invalid', 'true')
    await answerBusinessStep(page, { ownerName: 'Rowan Vale', businessName: 'Juniper Supply' })
    await continueButton(page).click()
    await expectStep(page, 3, 'Where does the team work?')

    await page.getByLabel('Monday closes').fill('08:00')
    await continueButton(page).click()

    await expect(page.getByTestId('setup-progress')).toHaveText('Step 3 of 5')
    await expect(page.getByLabel('Location name')).toHaveAccessibleDescription(/Give this location a name\./)
    await expect(page.getByLabel('Monday closes')).toHaveAccessibleDescription(/Closing time must be after opening time\./)
    await expect(page.getByLabel('Tuesday closes')).not.toHaveAttribute('aria-invalid', 'true')
    await expect(page.getByLabel('Location name')).toBeFocused()

    await page.getByLabel('Location name').fill('Harbor Road')
    await continueButton(page).click()
    await expect(page.getByLabel('Monday closes'), 'focus moves on to the error that is left').toBeFocused()

    await page.getByRole('switch', { name: 'Open past midnight' }).check()
    await continueButton(page).click()
    await expectStep(page, 4, 'What are your usual shifts?')
    expect(await sql('SELECT count(*) FROM business')).toEqual([[0]])
  })
})
