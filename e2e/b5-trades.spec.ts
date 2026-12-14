import type { Browser, Page, TestInfo } from '@playwright/test'
import { demo } from '../scripts/fixtures/demo.ts'
import { zonedInstant } from '../src/shared/time.ts'
import { minutesIn, openHours, personTotal } from './support/hours.ts'
import { PEOPLE, dayOf, gridCell, openTimeOff, openWeek, seedTimeOff, seedWeek, type PersonKey } from './support/schedule.ts'
import { runCron, ZONE } from './support/tasks.ts'
import { APP_URL, expect, resetDatabase, shellReady, signInAs, signInAsEmail, signOut, sql, test } from './support/test.ts'

const TEO_SHIFT = 'b5-teo-tuesday'
const FULL_DAY = { starts: 9 * 60, ends: 17 * 60 }
/** The Tuesday shift as a screen reader names it, which the Offer button carries. */
const TUESDAY = /Tuesday, May 4/

const toast = (page: Page, text: string | RegExp) => page.getByRole('region', { name: 'Notifications' }).getByText(text).last()
const emailOf = (person: PersonKey) => demo.people.find((entry) => entry.id === PEOPLE[person].id)?.email ?? ''
const tradeState = async (shiftId = TEO_SHIFT) => (await sql(`SELECT state FROM trade WHERE shift_id = '${shiftId}' ORDER BY created_at DESC LIMIT 1`))[0]?.[0]
const shiftOwner = async (shiftId = TEO_SHIFT) => (await sql(`SELECT person_id FROM shift WHERE id = '${shiftId}'`))[0]?.[0]

async function seedTeoShift(extra: Parameters<typeof seedWeek>[2] = []) {
  await seedWeek(dayOf(0), 'published', [{ id: TEO_SHIFT, person: 'teo', date: dayOf(1), ...FULL_DAY }, ...extra])
}

async function seedTrade(state: 'offered' | 'accepted', taker: PersonKey | null = null, id = 'b5-trade') {
  await sql(
    `INSERT INTO trade (id, shift_id, shift_version, from_person_id, to_person_id, taker_id, state) VALUES ('${id}', '${TEO_SHIFT}', 1, '${PEOPLE.teo.id}', NULL, ${taker ? `'${PEOPLE[taker].id}'` : 'NULL'}, '${state}')`,
  )
}

async function openMyShifts(page: Page) {
  await page.goto('/schedule?view=mine')
  await shellReady(page)
}

async function openTrades(page: Page, view: 'available' | 'mine' | 'waiting') {
  await page.goto(`/trades?view=${view}`)
  await shellReady(page)
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
}

/** A second device, signed in as someone else, the way a coworker holds their own phone. */
async function secondDevice(browser: Browser, testInfo: TestInfo, person: PersonKey): Promise<Page> {
  const { baseURL, viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = testInfo.project.use
  const context = await browser.newContext({ baseURL, viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
  const page = await context.newPage()
  await signInAsEmail(page, emailOf(person))
  return page
}

/** Offers Teo's Tuesday shift from My shifts: one tap on Offer, one on Offer shift. */
async function offerTuesday(page: Page, to?: PersonKey) {
  await openMyShifts(page)
  await page.getByRole('button', { name: TUESDAY }).filter({ hasText: 'Offer' }).click()
  const sheet = page.getByRole('dialog', { name: 'Offer this shift' })
  if (to) await sheet.getByLabel('Offer to').selectOption(PEOPLE[to].id)
  await sheet.getByRole('button', { name: 'Offer shift' }).click()
  await expect(sheet).toBeHidden()
}

test.describe('trades', () => {
  test.use({ startFrom: 'demo', viewer: 'staff' })
  test.afterAll(() => resetDatabase('demo'))

  // Lane 1. The time-off approval from B4 behaves as it did before trades.
  test('a manager still approves time off and the days show as blocked', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await seedTimeOff({ id: 'b5-off', person: 'teo', firstDay: dayOf(1), lastDay: dayOf(2), state: 'requested' })
    await signOut(page)
    await signInAs(page, 'manager')
    await openTimeOff(page, 'approvals')
    await page.getByTestId('pending-request').getByRole('button', { name: /^Approve/ }).click()
    await expect(toast(page, /Approved May 4 – 5 for Teo Marsh/)).toBeVisible()
    await openWeek(page)
    await expect(gridCell(page, 'teo', dayOf(1))).toHaveAttribute('data-away', 'time_off')
    await page.screenshot({ path: testInfo.outputPath('timeoff-regression.png') })
  })

  // Lane 2.
  test('a coworker takes an offered shift, a manager approves, and the grid and hours follow', async ({ page, browser, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await seedTeoShift()
    await offerTuesday(page)
    await expect(toast(page, 'Offered to anyone free to work it.')).toBeVisible()
    await expect(page.getByRole('listitem').filter({ hasText: 'Tuesday, May 4' }).getByText('On offer')).toBeVisible()

    const priya = await secondDevice(browser, testInfo, 'priya')
    await openTrades(priya, 'available')
    const offer = priya.getByTestId('trade').filter({ hasText: "Teo Marsh's shift" })
    await offer.getByRole('button', { name: /^Take shift/ }).click()
    await expect(toast(priya, /You took Teo Marsh's shift/)).toBeVisible()
    await priya.context().close()

    await signOut(page)
    await signInAs(page, 'manager')
    await openHours(page)
    expect(minutesIn(await personTotal(page, 'teo').innerText())).toBe(8 * 60)
    await expect(personTotal(page, 'priya')).toHaveCount(0)

    await openTrades(page, 'waiting')
    await expect(page.getByRole('radio', { name: 'Approvals (1)' })).toBeChecked()
    const waiting = page.getByTestId('trade')
    await expect(waiting).toContainText("Teo Marsh's shift, taken by Priya Lark")
    await waiting.getByRole('button', { name: /^Approve/ }).click()
    await expect(toast(page, 'Approved. The shift is now Priya Lark.')).toBeVisible()
    await expect(page.getByText('Nothing to answer')).toBeVisible()
    expect(await shiftOwner()).toBe(PEOPLE.priya.id)

    await openWeek(page)
    await expect(gridCell(page, 'priya', dayOf(1)).getByRole('button', { name: /^Priya Lark, / })).toBeVisible()
    await expect(gridCell(page, 'teo', dayOf(1)).getByRole('button', { name: /^Teo Marsh, / })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('trade-approved.png') })

    await openHours(page)
    await expect(personTotal(page, 'teo')).toHaveCount(0)
    expect(minutesIn(await personTotal(page, 'priya').innerText())).toBe(8 * 60)
  })

  // Lane 3.
  test('on a phone, offering and taking a shift take two taps or fewer each', async ({ page, browser, isMobile }, testInfo) => {
    test.skip(!isMobile, 'phone lane')
    await seedTeoShift()
    await openMyShifts(page)
    const offerButton = page.getByRole('button', { name: TUESDAY }).filter({ hasText: 'Offer' })
    expect((await offerButton.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
    await offerButton.tap()
    const sheet = page.getByRole('dialog', { name: 'Offer this shift' })
    await sheet.getByRole('button', { name: 'Offer shift' }).tap()
    await expect(sheet).toBeHidden()
    await expect(page.getByRole('listitem').filter({ hasText: 'Tuesday, May 4' }).getByText('On offer')).toBeVisible()

    const priya = await secondDevice(browser, testInfo, 'priya')
    await openTrades(priya, 'available')
    const take = priya.getByTestId('trade').getByRole('button', { name: /^Take shift/ })
    expect((await take.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
    await take.tap()
    await expect(toast(priya, /You took Teo Marsh's shift/)).toBeVisible()
    await expect.poll(() => tradeState()).toBe('accepted')
    await priya.screenshot({ path: testInfo.outputPath('trade-phone.png') })
    await priya.context().close()
  })

  // Lane 4.
  test('an offer to anyone shows only to coworkers free to work it', async ({ page, browser, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await seedTeoShift()
    await seedTimeOff({ id: 'b5-jonah-off', person: 'jonah', firstDay: dayOf(1), lastDay: dayOf(1), state: 'approved' })
    await offerTuesday(page)

    const priya = await secondDevice(browser, testInfo, 'priya')
    await openTrades(priya, 'available')
    await expect(priya.getByTestId('trade').filter({ hasText: "Teo Marsh's shift" })).toBeVisible()
    await priya.screenshot({ path: testInfo.outputPath('open-offer.png') })
    await priya.context().close()

    const jonah = await secondDevice(browser, testInfo, 'jonah')
    await openTrades(jonah, 'available')
    await expect(jonah.getByText('No open shifts')).toBeVisible()
    await jonah.context().close()
  })

  // Lane 5.
  test.describe('a refused acceptance', () => {
    test.use({ viewer: null, allowedConsoleErrors: [/status of 409/] })

    test('refuses a trade that would double book the taker, and says why', async ({ page, isMobile }, testInfo) => {
      test.skip(isMobile, 'laptop lane')
      await seedTeoShift()
      await seedTrade('offered')
      await signInAsEmail(page, emailOf('priya'))
      // Booked after the offer reached her list, so she sees it and is refused when she takes it.
      await openTrades(page, 'available')
      await sql(`INSERT INTO shift (id, week_id, person_id, date, starts, ends) SELECT 'b5-priya-clash', week_id, '${PEOPLE.priya.id}', date, 720, 1200 FROM shift WHERE id = '${TEO_SHIFT}'`)
      await page.getByTestId('trade').getByRole('button', { name: /^Take shift/ }).click()
      await expect(toast(page, /You cannot take this shift\. Priya Lark already works/)).toBeVisible()
      expect(await tradeState()).toBe('offered')
      await page.screenshot({ path: testInfo.outputPath('trade-conflict.png') })
    })
  })

  // Lane 6.
  test('a manager declines an accepted trade, the shift stays, and both people see the answer', async ({ page, browser, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await seedTeoShift()
    await seedTrade('accepted', 'priya')
    await signOut(page)
    await signInAs(page, 'manager')
    await openTrades(page, 'waiting')
    await page.getByTestId('trade').getByRole('button', { name: /^Decline/ }).click()
    const sheet = page.getByRole('dialog', { name: 'Decline this trade?' })
    await sheet.getByLabel('Note (optional)').fill('We need Teo for the delivery.')
    await sheet.getByRole('button', { name: 'Decline trade' }).click()
    await expect(toast(page, 'Declined. The shift stays with Teo Marsh.')).toBeVisible()
    expect(await shiftOwner()).toBe(PEOPLE.teo.id)
    expect(await tradeState()).toBe('declined')

    for (const person of ['teo', 'priya'] as const) {
      const device = await secondDevice(browser, testInfo, person)
      await openTrades(device, 'mine')
      const entry = device.getByTestId('trade')
      await expect(entry).toContainText('Declined')
      await expect(entry).toContainText('Imani Brook: “We need Teo for the delivery.”')
      if (person === 'teo') await device.screenshot({ path: testInfo.outputPath('trade-declined.png') })
      await device.context().close()
    }
  })

  // Lane 7.
  test('cancelling an offer before anyone takes it removes it from every list', async ({ page, browser, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await seedTeoShift()
    await offerTuesday(page)
    await openTrades(page, 'mine')
    await page.getByTestId('trade').getByRole('button', { name: /^Cancel offer/ }).click()
    await expect(toast(page, 'Offer cancelled.')).toBeVisible()
    await expect(page.getByTestId('trade')).toContainText('Cancelled')
    expect(await tradeState()).toBe('cancelled')

    const priya = await secondDevice(browser, testInfo, 'priya')
    await openTrades(priya, 'available')
    await expect(priya.getByText('No open shifts')).toBeVisible()
    await priya.context().close()

    await openMyShifts(page)
    await expect(page.getByRole('button', { name: TUESDAY }).filter({ hasText: 'Offer' })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('trade-cancelled.png') })
  })

  // Lane 8.
  test.describe('two people at once', () => {
    test.use({ viewer: null, allowedConsoleErrors: [/status of 409/] })

    test('exactly one of two people who take the same offer at once gets it', async ({ browser, isMobile }, testInfo) => {
      test.skip(isMobile, 'laptop lane')
      await seedTeoShift()
      await seedTrade('offered')
      const [priya, jonah] = await Promise.all([secondDevice(browser, testInfo, 'priya'), secondDevice(browser, testInfo, 'jonah')])
      await Promise.all([openTrades(priya, 'available'), openTrades(jonah, 'available')])
      const answers = await Promise.all(
        [priya, jonah].map(async (device) => {
          const answer = device.waitForResponse((response) => response.url().endsWith('/accept'))
          await device.getByTestId('trade').getByRole('button', { name: /^Take shift/ }).click()
          return (await answer).status()
        }),
      )
      expect(answers.toSorted()).toEqual([200, 409])
      const loser = answers[0] === 409 ? priya : jonah
      await expect(toast(loser, /Someone (else just changed this trade|has already taken this shift)/)).toBeVisible()
      await loser.screenshot({ path: testInfo.outputPath('trade-race.png') })
      expect(await tradeState()).toBe('accepted')
      await Promise.all([priya.context().close(), jonah.context().close()])
    })
  })

  // Lane 9.
  test.describe('expiry', () => {
    test.use({ viewer: null, allowedConsoleErrors: [/status of 409/] })

    test('an offer expires once its shift starts and can no longer be taken', async ({ page, isMobile }, testInfo) => {
      test.skip(isMobile, 'laptop lane')
      await seedTeoShift()
      await seedTrade('offered')
      // The clock moved to an hour after the shift starts. The tick signs everyone out, so people sign in after it.
      await runCron(zonedInstant(dayOf(1), 10 * 60, ZONE))
      expect(await tradeState()).toBe('expired')

      await signInAsEmail(page, emailOf('priya'))
      await openTrades(page, 'available')
      await expect(page.getByText('No open shifts')).toBeVisible()
      const taken = await page.request.post('/api/trades/b5-trade/accept', { headers: { origin: APP_URL } })
      expect(taken.status()).toBe(409)

      await signOut(page)
      await signInAs(page, 'staff')
      await openTrades(page, 'mine')
      await expect(page.getByTestId('trade')).toContainText('Expired')
      await page.screenshot({ path: testInfo.outputPath('trade-expired.png') })
    })
  })

  // Lane 10.
  test.describe('someone else’s shift', () => {
    test.use({ allowedConsoleErrors: [/status of 403/] })

    test('offering a shift that is not yours through the API is refused with 403', async ({ page, isMobile }, testInfo) => {
      test.skip(isMobile, 'laptop lane')
      await seedTeoShift([{ id: 'b5-priya-shift', person: 'priya', date: dayOf(2), ...FULL_DAY }])
      await openTrades(page, 'available')
      const response = await page.request.post('/api/trades', { headers: { origin: APP_URL }, data: { shiftId: 'b5-priya-shift', toPersonId: null } })
      expect(response.status()).toBe(403)
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('forbidden')
      expect(await sql("SELECT COUNT(*) FROM trade WHERE shift_id = 'b5-priya-shift'")).toEqual([[0]])
      await page.screenshot({ path: testInfo.outputPath('trade-forbidden.png') })
    })
  })
})
