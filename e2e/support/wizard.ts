import { expect, type Page } from '@playwright/test'

export interface WizardAnswers {
  ownerName: string
  businessName: string
  /** Location names, in order. Each keeps the wizard's default hours. */
  locations: string[]
}

export const continueButton = (page: Page) => page.getByRole('button', { name: 'Continue' })

export async function expectStep(page: Page, step: number, title: string): Promise<void> {
  await expect(page.getByTestId('setup-progress')).toHaveText(`Step ${step} of 5`)
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeFocused()
}

/** Fills the first step and moves to the second. The page must already show the wizard. */
export async function answerBusinessStep(page: Page, answers: Pick<WizardAnswers, 'ownerName' | 'businessName'>) {
  await page.getByLabel('Your name').fill(answers.ownerName)
  await page.getByLabel('Business name').fill(answers.businessName)
  await continueButton(page).click()
  await expectStep(page, 2, 'How often do you pay people?')
}

/**
 * Walks the whole setup wizard as the signed-in owner and lands on Today.
 * `onStep` runs on every step before it is answered, for checks that apply to each one.
 */
export async function completeWizard(
  page: Page,
  answers: WizardAnswers,
  onStep: (step: number) => Promise<void> = async () => {},
): Promise<void> {
  await expect(page).toHaveURL(/\/setup$/)
  await onStep(1)
  await answerBusinessStep(page, answers)

  await onStep(2)
  await continueButton(page).click()
  await expectStep(page, 3, 'Where does the team work?')

  for (const [index, name] of answers.locations.entries()) {
    if (index > 0) await page.getByRole('button', { name: 'Add another location' }).click()
    await page.getByLabel('Location name').nth(index).fill(name)
  }
  await onStep(3)
  await continueButton(page).click()
  await expectStep(page, 4, 'What are your usual shifts?')

  await onStep(4)
  await continueButton(page).click()
  await expectStep(page, 5, 'Choose what to use')

  await onStep(5)
  await page.getByRole('button', { name: 'Finish setup' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible()
}
