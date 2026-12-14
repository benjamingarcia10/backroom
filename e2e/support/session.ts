import type { Page } from '@playwright/test'
import { APP_URL, FAKE_GOOGLE_URL } from '../../playwright.config.ts'
import { demo } from '../../scripts/fixtures/demo.ts'
import { localSecrets } from '../../scripts/lib/local-server.ts'
import type { Role } from '../../src/shared/domain.ts'

/** The account the test server treats as the owner of a fresh deployment. */
export const OWNER_EMAIL = localSecrets.OWNER_EMAIL
/** An account that exists at the fake Google and that no fixture invites. */
export const STRANGER_EMAIL = 'stranger@example.com'

function demoEmail(role: Role): string {
  const person = demo.people.find((candidate) => candidate.role === role && candidate.state === 'active')
  if (!person) throw new Error(`The demo fixture has no active ${role}`)
  return person.email
}

/** One active person of each role from the demo fixture. */
export const DEMO_ACCOUNTS: Record<Role, string> = {
  owner: demoEmail('owner'),
  manager: demoEmail('manager'),
  staff: demoEmail('staff'),
}

/**
 * Signs in through the real flow: the app's start route, the fake Google
 * account page, and the app's callback. The page ends wherever the app sends
 * that email, which is the sign-in page again when the app refuses it.
 */
export async function signInAsEmail(page: Page, email: string, options: { returnTo?: string } = {}): Promise<void> {
  const query = options.returnTo ? `?return=${encodeURIComponent(options.returnTo)}` : ''
  await page.goto(`/api/auth/google/start${query}`)
  await page.waitForURL(`${FAKE_GOOGLE_URL}/**`)
  await page.getByRole('textbox', { name: 'Another email' }).fill(email)
  // The app's first request after it loads. Waiting for it leaves nothing in flight for the test to trip over.
  const settled = page.waitForResponse('**/api/bootstrap')
  await page.getByRole('button', { name: 'Use this email' }).click()
  await page.waitForURL((url) => url.origin === APP_URL)
  await settled
}

/** Signs in as the demo fixture's owner, manager or first staff member. */
export function signInAs(page: Page, role: Role): Promise<void> {
  return signInAsEmail(page, DEMO_ACCOUNTS[role])
}

/** Signs out through the account sheet, the way a person does. */
export async function signOut(page: Page): Promise<void> {
  await page.getByTestId('account-button').filter({ visible: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Sign out' }).click()
  await page.waitForURL('**/sign-in')
}
