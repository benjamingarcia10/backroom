import path from 'node:path'
import type { Page } from '@playwright/test'
import { PEOPLE, dayOf, seedWeek } from './support/schedule.ts'
import { expect, resetDatabase, shellReady, signInAs, signInAsEmail, signOut, sql, test } from './support/test.ts'

const shot = (name: string) => path.join('docs', 'review', `b5-${name}.png`)
const FULL_DAY = { starts: 540, ends: 1020 }

/** Teo has offered Tuesday to anyone, Jonah has offered Wednesday to Priya, and Priya took Teo's Thursday, which now clashes with a shift of hers. */
async function seedTrades() {
  await seedWeek(dayOf(0), 'published', [
    { id: 'shot-teo-tue', person: 'teo', date: dayOf(1), ...FULL_DAY },
    { id: 'shot-jonah-wed', person: 'jonah', date: dayOf(2), starts: 720, ends: 1260 },
    { id: 'shot-teo-thu', person: 'teo', date: dayOf(3), ...FULL_DAY },
    { id: 'shot-priya-thu', person: 'priya', date: dayOf(3), starts: 480, ends: 720 },
  ])
  await sql(
    `INSERT INTO trade (id, shift_id, shift_version, from_person_id, to_person_id, taker_id, state, note) VALUES
      ('shot-trade-1', 'shot-teo-tue', 1, '${PEOPLE.teo.id}', NULL, NULL, 'offered', 'Dentist appointment'),
      ('shot-trade-2', 'shot-jonah-wed', 1, '${PEOPLE.jonah.id}', '${PEOPLE.priya.id}', NULL, 'offered', NULL),
      ('shot-trade-3', 'shot-teo-thu', 1, '${PEOPLE.teo.id}', NULL, '${PEOPLE.priya.id}', 'accepted', NULL)`,
  )
}

async function open(page: Page, url: string) {
  await page.goto(url)
  await shellReady(page)
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
}

/**
 * Saves the screenshots the operator reviews. It runs only on request.
 *
 *   REVIEW_SHOTS=1 npm run e2e -- b5-review-shots
 */
test.describe('trades review screenshots', () => {
  test.skip(!process.env.REVIEW_SHOTS, 'set REVIEW_SHOTS=1 to refresh docs/review')
  test.use({ startFrom: 'demo', viewer: 'manager' })
  test.afterAll(() => resetDatabase('demo'))

  test('approvals with a conflict', async ({ page, isMobile }) => {
    await seedTrades()
    await open(page, '/trades?view=waiting')
    await expect(page.getByTestId('trade-conflicts')).toBeVisible()
    await page.screenshot({ path: shot(`approvals-${isMobile ? 'phone' : 'laptop'}`), fullPage: true })
  })

  test('open shifts and my shifts, as staff', async ({ page, isMobile }) => {
    await seedTrades()
    await signOut(page)
    await signInAs(page, 'staff')
    await open(page, '/schedule?view=mine')
    await page.screenshot({ path: shot(`myshifts-${isMobile ? 'phone' : 'laptop'}`), fullPage: true })
    await page.getByRole('button', { name: /^Offer / }).first().click()
    await expect(page.getByRole('dialog', { name: 'Offer this shift' })).toBeVisible()
    await page.screenshot({ path: shot(`offer-${isMobile ? 'phone' : 'laptop'}`) })
  })

  test('open shifts for the coworker named in an offer', async ({ page, isMobile }) => {
    await seedTrades()
    await signOut(page)
    await signInAsEmail(page, 'staff2@example.com')
    await open(page, '/trades?view=available')
    await expect(page.getByTestId('trade')).toHaveCount(2)
    await page.screenshot({ path: shot(`open-${isMobile ? 'phone' : 'laptop'}`), fullPage: true })
  })
})
