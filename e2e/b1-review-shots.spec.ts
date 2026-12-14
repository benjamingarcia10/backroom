import path from 'node:path'
import { shellReady, test } from './support/test.ts'

/**
 * Saves the screenshots the operator reviews. It runs only on request,
 * because the Today page shows the date and would change the files daily.
 *
 *   REVIEW_SHOTS=1 npm run e2e -- b1-review-shots
 */
test.describe('review screenshots', () => {
  test.skip(!process.env.REVIEW_SHOTS, 'set REVIEW_SHOTS=1 to refresh docs/review')

  for (const scheme of ['light', 'dark'] as const) {
    test(`shell in ${scheme} mode`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme })
      await page.goto('/')
      await shellReady(page)
      const suffix = scheme === 'dark' ? '-dark' : ''
      await page.screenshot({
        path: path.join('docs', 'review', `b1-shell-${testInfo.project.name}${suffix}.png`),
      })
    })
  }
})
