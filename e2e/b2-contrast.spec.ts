import { contrastFailures } from './support/contrast.ts'
import { OWNER_EMAIL, expect, resetDatabase, shellReady, signInAsEmail, test } from './support/test.ts'
import { answerBusinessStep, continueButton } from './support/wizard.ts'

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} mode`, () => {
    test('people and settings meet 4.5 to 1 text contrast, sheets included', async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme })
      await page.goto('/people')
      await shellReady(page)
      await expect(page.getByRole('list', { name: 'Team' })).toBeVisible()
      expect(await contrastFailures(page), 'people').toEqual([])
      await page.getByRole('button', { name: 'Invite', exact: true }).click()
      await page.getByRole('button', { name: 'Add to the team' }).click()
      await expect(page.getByRole('dialog', { name: 'Invite someone' }).getByLabel('Name')).toHaveAccessibleDescription(/Enter their name/)
      expect(await contrastFailures(page), 'invite sheet with errors').toEqual([])

      await page.goto('/settings')
      await expect(page.getByRole('list', { name: 'Locations' })).toBeVisible()
      expect(await contrastFailures(page), 'settings').toEqual([])
      await page.getByRole('button', { name: 'Edit pay period' }).click()
      await expect(page.getByRole('dialog', { name: 'Pay period' })).toBeVisible()
      expect(await contrastFailures(page), 'pay period sheet').toEqual([])
    })

    test.describe('signed out', () => {
      test.use({ viewer: null })

      test('the sign-in page meets it, with a refusal showing', async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme })
        await page.goto('/sign-in?error=not_invited')
        await expect(page.getByRole('alert')).toBeVisible()
        expect(await contrastFailures(page)).toEqual([])
      })
    })

    test.describe('a fresh deployment', () => {
      test.use({ viewer: null, startFrom: 'empty' })
      test.afterAll(() => resetDatabase('demo'))

      test('every wizard step meets it', async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme })
        await signInAsEmail(page, OWNER_EMAIL)
        await expect(page).toHaveURL(/\/setup$/)
        expect(await contrastFailures(page), 'step 1').toEqual([])
        await answerBusinessStep(page, { ownerName: 'Rowan Vale', businessName: 'Juniper Supply' })
        for (const step of [2, 3, 4, 5]) {
          await expect(page.getByTestId('setup-progress')).toHaveText(`Step ${step} of 5`)
          if (step === 3) {
            await continueButton(page).click()
            await expect(page.getByLabel('Location name')).toHaveAccessibleDescription(/Give this location a name/)
            expect(await contrastFailures(page), 'step 3 with an error').toEqual([])
            await page.getByLabel('Location name').fill('Harbor Road')
          }
          expect(await contrastFailures(page), `step ${step}`).toEqual([])
          if (step < 5) await continueButton(page).click()
        }
      })
    })
  })
}
