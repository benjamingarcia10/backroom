import { expect, test as base, type Page } from '@playwright/test'
import { APP_URL } from '../../playwright.config.ts'
import type { Role } from '../../src/shared/domain.ts'
import { signInAs } from './session.ts'

export { expect }
export { resetDatabase } from './database.ts'
export { signInAs, signInAsEmail, signOut, DEMO_ACCOUNTS, OWNER_EMAIL, STRANGER_EMAIL } from './session.ts'
export { APP_URL }

interface Fixtures {
  /**
   * Who is signed in when the test starts. The default is the demo owner.
   * Change it for a file or a describe block with `test.use({ viewer: 'staff' })`,
   * and use `null` to start signed out.
   */
  viewer: Role | null
  signedIn: void
  /** Console errors a test expects, as patterns. Anything else fails the test. */
  allowedConsoleErrors: RegExp[]
  consoleGuard: void
}

/**
 * The test function every spec imports. It fails a test when the page logs
 * an error or throws, because a clean pass with a red console is not a pass.
 */
export const test = base.extend<Fixtures>({
  allowedConsoleErrors: [[], { option: true }],
  viewer: ['owner', { option: true }],
  signedIn: [
    async ({ page, viewer }, use) => {
      if (viewer) await signInAs(page, viewer)
      await use()
    },
    { auto: true },
  ],
  consoleGuard: [
    async ({ page, allowedConsoleErrors }, use) => {
      const problems: string[] = []
      page.on('console', (message) => {
        if (message.type() === 'error') problems.push(message.text())
      })
      page.on('pageerror', (error) => problems.push(String(error)))
      await use()
      const unexpected = problems.filter((text) => !allowedConsoleErrors.some((pattern) => pattern.test(text)))
      expect(unexpected, 'the browser console stayed free of errors').toEqual([])
    },
    { auto: true },
  ],
})

export const SECTIONS = [
  'Today',
  'Schedule',
  'Time off',
  'Trades',
  'Hours',
  'Announcements',
  'Handbook',
  'People',
  'Settings',
] as const

export const DEMO_BUSINESS = 'Maple & Finch'

export function isPhone(projectName: string): boolean {
  return projectName === 'phone'
}

/** Waits until the shell has its data, which is when the business name replaces its placeholder. */
export async function shellReady(page: Page): Promise<void> {
  await expect(page.getByTestId('business-name').filter({ visible: true })).toHaveText(DEMO_BUSINESS)
  await expect(page.locator('[data-page-title]')).toBeVisible()
}

/** True when nothing makes the page wider than the screen. */
export async function hasNoHorizontalScroll(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const root = document.documentElement
    return root.scrollWidth <= root.clientWidth && document.body.scrollWidth <= root.clientWidth
  })
}

/** Elements that poke out past either side of the screen. An empty list is the pass. */
export async function overflowingElements(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth
    const found: string[] = []
    for (const element of document.querySelectorAll<HTMLElement>('body *')) {
      if (!element.checkVisibility()) continue
      if (element.closest('.visually-hidden')) continue
      const box = element.getBoundingClientRect()
      if (box.width === 0 || box.height === 0) continue
      if (box.right > width + 0.5 || box.left < -0.5) {
        found.push(`${element.tagName.toLowerCase()}.${element.className} [${Math.round(box.left)}, ${Math.round(box.right)}]`)
      }
    }
    return found
  })
}
