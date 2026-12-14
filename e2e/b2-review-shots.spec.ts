import path from 'node:path'
import { OWNER_EMAIL, resetDatabase, shellReady, signInAsEmail, test, expect } from './support/test.ts'
import { answerBusinessStep, continueButton, expectStep } from './support/wizard.ts'

const shot = (name: string) => path.join('docs', 'review', `b2-${name}.png`)

/**
 * Saves the screenshots the operator reviews. It runs only on request.
 *
 *   REVIEW_SHOTS=1 npm run e2e -- b2-review-shots
 */
test.describe('review screenshots', () => {
  test.skip(!process.env.REVIEW_SHOTS, 'set REVIEW_SHOTS=1 to refresh docs/review')
  test.afterAll(() => resetDatabase('demo'))

  test.describe('on a fresh deployment', () => {
    test.use({ viewer: null, startFrom: 'empty' })

    test('wizard, at the locations step', async ({ page }, testInfo) => {
      await signInAsEmail(page, OWNER_EMAIL)
      await answerBusinessStep(page, { ownerName: 'Rowan Vale', businessName: 'Maple & Finch' })
      await continueButton(page).click()
      await expectStep(page, 3, 'Where does the team work?')
      await page.getByLabel('Location name').fill('Main Street')
      await page.getByLabel('Address (optional)').fill('100 Example Street')
      await page.getByRole('switch', { name: 'Saturday' }).check()
      await page.getByLabel('Saturday opens').fill('10:00')
      await page.getByLabel('Saturday closes').fill('16:00')
      await page.getByRole('heading', { level: 1 }).click()
      await page.screenshot({ path: shot(`wizard-${testInfo.project.name}`) })
    })
  })

  test.describe('with the demo business', () => {
    test.use({ startFrom: 'demo' })

    test('people', async ({ page, isMobile }, testInfo) => {
      test.skip(isMobile, 'laptop shot')
      await page.goto('/people')
      await shellReady(page)
      await expect(page.getByRole('list', { name: 'Team' })).toBeVisible()
      await page.screenshot({ path: shot(`people-${testInfo.project.name}`) })
    })

    test('settings', async ({ page, isMobile }, testInfo) => {
      test.skip(!isMobile, 'phone shot')
      await page.goto('/settings')
      await shellReady(page)
      await expect(page.getByRole('list', { name: 'Locations' })).toBeVisible()
      await page.screenshot({ path: shot(`settings-${testInfo.project.name}`) })
    })
  })

  test.describe('signed out', () => {
    test.use({ viewer: null, startFrom: 'demo' })

    test('sign-in', async ({ page, isMobile }, testInfo) => {
      test.skip(!isMobile, 'phone shot')
      await page.goto('/sign-in')
      await expect(page.getByTestId('sign-in-name')).toBeVisible()
      await page.screenshot({ path: shot(`signin-${testInfo.project.name}`) })
    })
  })
})
