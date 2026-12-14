import { expect, type Browser, type Locator, type Page } from '@playwright/test'
import { APP_URL } from '../../playwright.config.ts'
import { MAIN_STREET } from './schedule.ts'
import { signInAsEmail } from './session.ts'
import { sql } from './database.ts'

export const PINS = { teo: '4826', priya: '7351', imani: '6093' } as const

/** Opening runs every day at Main Street, so Today always has a checklist to tick. */
export async function openingEveryDay(): Promise<void> {
  await sql(`UPDATE checklist_template SET weekdays = CASE location_id WHEN '${MAIN_STREET}' THEN 127 ELSE 0 END`)
}

/** Sets a person's PIN through the real route, from a browser of their own. */
export async function setPinAs(browser: Browser, email: string, pin: string): Promise<void> {
  const context = await browser.newContext({ baseURL: APP_URL })
  try {
    const page = await context.newPage()
    await signInAsEmail(page, email)
    const response = await page.request.put('/api/pin', { data: { pin }, headers: { origin: APP_URL } })
    expect(response.status(), await response.text()).toBe(200)
  } finally {
    await context.close()
  }
}

/** Makes the page's browser a shared device for Main Street, the way a signed-in manager does. */
export async function enrolThisBrowser(page: Page, name = 'Counter tablet'): Promise<void> {
  await page.goto('/devices')
  await page.getByRole('button', { name: 'Use this browser' }).click()
  const sheet = page.getByRole('dialog', { name: 'Use this browser as a shared device' })
  await sheet.getByLabel('Name').fill(name)
  await sheet.getByLabel('Location').selectOption({ label: 'Main Street' })
  await sheet.getByRole('button', { name: 'Make it a shared device' }).click()
  await expect(page.getByTestId('device-bar')).toBeVisible()
}

export function pinDialog(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Who is this?' })
}

/** Taps the person's name, then their PIN on the keypad, then OK. */
export async function enterPin(page: Page, name: string, pin: string): Promise<void> {
  const dialog = pinDialog(page)
  await dialog.getByRole('button', { name }).click()
  for (const digit of pin) await dialog.getByRole('button', { name: digit, exact: true }).click()
  await dialog.getByRole('button', { name: 'OK', exact: true }).click()
}

export function tickBox(page: Page, label: string): Locator {
  return page.getByRole('checkbox', { name: label })
}
