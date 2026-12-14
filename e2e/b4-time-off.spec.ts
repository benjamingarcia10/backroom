import type { Page } from '@playwright/test'
import { PEOPLE, dayOf, gridCell, openTimeOff, openWeek, seedTimeOff } from './support/schedule.ts'
import { expect, hasNoHorizontalScroll, resetDatabase, signInAs, signOut, sql, test } from './support/test.ts'

const toast = (page: Page, text: string | RegExp) => page.getByRole('region', { name: 'Notifications' }).getByText(text).last()
const stateOf = async (id: string) => (await sql(`SELECT state FROM time_off WHERE id = '${id}'`))[0]?.[0]

async function request(page: Page, firstDay: string, lastDay: string, note?: string) {
  await page.getByRole('button', { name: 'Request time off' }).click()
  const form = page.getByRole('dialog', { name: 'Request time off' })
  await form.getByLabel('First day').fill(firstDay)
  await form.getByLabel('Last day').fill(lastDay)
  if (note) await form.getByLabel('Note (optional)').fill(note)
  return form
}

test.describe('time off', () => {
  test.use({ startFrom: 'demo', viewer: 'staff' })
  test.afterAll(() => resetDatabase('demo'))

  // Lane 2.
  test('a staff member asks for three days, a manager approves, and the days show as blocked in the grid', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await openTimeOff(page, 'mine')
    await expect(page.getByText('No time off requests')).toBeVisible()
    const form = await request(page, dayOf(1), dayOf(3), 'Family visit')
    await expect(form.getByTestId('request-summary')).toHaveText('3 days: Tuesday, May 4 to Thursday, May 6')
    await form.getByRole('button', { name: 'Send request' }).click()
    await expect(form).toBeHidden()
    await expect(toast(page, /Request sent/)).toBeVisible()
    const mine = page.getByTestId('request')
    await expect(mine).toHaveCount(1)
    await expect(mine).toContainText('May 4 – 6')
    await expect(mine).toContainText('Waiting')

    await signOut(page)
    await signInAs(page, 'manager')
    await openTimeOff(page, 'approvals')
    await expect(page.getByRole('radio', { name: 'Approvals (1)' })).toBeChecked()
    const pending = page.getByTestId('pending-request')
    await expect(pending).toContainText(PEOPLE.teo.name)
    await expect(pending).toContainText('Family visit')
    await expect(pending).toContainText('No shifts on these days.')
    await pending.getByRole('button', { name: /^Approve/ }).click()
    await expect(toast(page, 'Approved May 4 – 6 for Teo Marsh.')).toBeVisible()
    await expect(page.getByText('Nothing to answer')).toBeVisible()
    await expect(page.getByTestId('upcoming-request')).toContainText(PEOPLE.teo.name)
    await expect(page.getByRole('radio', { name: 'Approvals', exact: true })).toBeChecked()

    await openWeek(page)
    for (const day of [1, 2, 3]) {
      await expect(gridCell(page, 'teo', dayOf(day))).toHaveAttribute('data-away', 'time_off')
      await expect(gridCell(page, 'teo', dayOf(day))).toContainText('Time off')
    }
    for (const day of [0, 4]) await expect(gridCell(page, 'teo', dayOf(day))).not.toHaveAttribute('data-away')
    await expect(gridCell(page, 'priya', dayOf(2))).not.toHaveAttribute('data-away')
    await page.screenshot({ path: testInfo.outputPath('approved.png') })
  })

  // Lane 3.
  test('on a phone, the request form uses native date inputs and the request lists as waiting', async ({ page, isMobile }, testInfo) => {
    test.skip(!isMobile, 'phone lane')
    await openTimeOff(page, 'mine')
    await page.getByRole('button', { name: 'Request time off' }).click()
    const form = page.getByRole('dialog', { name: 'Request time off' })
    const first = form.getByLabel('First day')
    for (const field of [first, form.getByLabel('Last day')]) {
      await expect(field).toHaveAttribute('type', 'date')
      expect(await field.evaluate((input) => parseFloat(getComputedStyle(input).fontSize)), 'no zoom on focus').toBeGreaterThanOrEqual(16)
      expect((await field.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
    }
    await first.tap()
    await expect(first).toBeFocused()
    // The picker itself belongs to the phone. It opens only for a real touch, and it opening without an error is what a page can see.
    expect(await first.evaluate((input: HTMLInputElement) => typeof input.showPicker)).toBe('function')

    await first.fill(dayOf(2))
    await expect(form.getByLabel('Last day'), 'one day off needs one pick').toHaveValue(dayOf(2))
    await expect(form.getByTestId('request-summary')).toHaveText('1 day: Wednesday, May 5')
    await form.getByRole('button', { name: 'Send request' }).click()
    await expect(form).toBeHidden()

    const mine = page.getByTestId('request')
    await expect(mine).toHaveAttribute('data-state', 'requested')
    await expect(mine).toContainText('Wed, May 5')
    await expect(mine).toContainText('Waiting')
    expect(await hasNoHorizontalScroll(page)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('request-phone.png') })
  })

  test.describe('with dates that cannot be sent', () => {
    test.use({ allowedConsoleErrors: [/status of 409/] })

  test('the form says what is wrong with the dates, and refuses days already asked for', async ({ page }) => {
    await seedTimeOff({ id: 'off-taken', person: 'teo', firstDay: dayOf(1), lastDay: dayOf(2), state: 'requested' })
    await openTimeOff(page, 'mine')
    await page.getByRole('button', { name: 'Request time off' }).click()
    const form = page.getByRole('dialog', { name: 'Request time off' })
    await form.getByRole('button', { name: 'Send request' }).click()
    await expect(form.getByText('Choose the first day.')).toBeVisible()
    await expect(form.getByLabel('First day')).toBeFocused()

    await form.getByLabel('First day').fill(dayOf(3))
    await form.getByLabel('Last day').fill(dayOf(2))
    await form.getByRole('button', { name: 'Send request' }).click()
    await expect(form.getByText('The last day must be on or after the first day.')).toBeVisible()

    await form.getByLabel('First day').fill(dayOf(2))
    await form.getByLabel('Last day').fill(dayOf(4))
    await form.getByRole('button', { name: 'Send request' }).click()
    await expect(form.getByText(/You already have a request that covers some of these days/)).toBeVisible()
    await expect(form).toBeVisible()
    expect(await sql('SELECT count(*) FROM time_off')).toEqual([[1]])
  })
  })

  // Lane 7.
  test('a manager declines with a note, and the requester sees the note', async ({ page }, testInfo) => {
    await seedTimeOff({ id: 'off-decline', person: 'teo', firstDay: dayOf(0), lastDay: dayOf(0), state: 'requested' })
    await signOut(page)
    await signInAs(page, 'manager')
    await openTimeOff(page, 'approvals')
    await page.getByTestId('pending-request').getByRole('button', { name: /^Decline/ }).click()
    const form = page.getByRole('dialog', { name: 'Decline this request?' })
    await expect(form).toContainText('Teo Marsh, Monday, May 3')
    await form.getByLabel('Note (optional)').fill('We are short that week. Ask Priya to swap?')
    await form.getByRole('button', { name: 'Decline request' }).click()
    await expect(form).toBeHidden()
    await expect(page.getByText('Nothing to answer')).toBeVisible()
    expect(await stateOf('off-decline')).toBe('declined')

    await signOut(page)
    await signInAs(page, 'staff')
    await openTimeOff(page, 'mine')
    const mine = page.getByTestId('request')
    await expect(mine).toContainText('Declined')
    await expect(mine.getByTestId('answer')).toHaveText('Declined by Imani Brook: We are short that week. Ask Priya to swap?')
    await expect(mine.getByRole('button')).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('declined.png') })
  })

  // Lane 8.
  test('the requester cancels approved time off, and the block leaves the grid', async ({ page, isMobile }, testInfo) => {
    await seedTimeOff({ id: 'off-cancel', person: 'teo', firstDay: dayOf(1), lastDay: dayOf(2), state: 'approved' })
    await openTimeOff(page, 'mine')
    const mine = page.getByTestId('request')
    await expect(mine.getByTestId('answer')).toHaveText('Approved by Imani Brook.')
    await mine.getByRole('button', { name: /^Cancel time off/ }).click()
    const confirm = page.getByRole('dialog', { name: 'Cancel this time off?' })
    await expect(confirm.getByRole('button', { name: 'Keep it' })).toBeFocused()
    await confirm.getByRole('button', { name: 'Cancel time off' }).click()
    await expect(mine).toContainText('Cancelled')
    await expect(mine.getByRole('button')).toHaveCount(0)
    expect(await stateOf('off-cancel')).toBe('cancelled')

    await signOut(page)
    await signInAs(page, 'manager')
    await openWeek(page, undefined, dayOf(1))
    if (isMobile) {
      await expect(page.getByText('Nobody is scheduled')).toBeVisible()
      await expect(page.getByRole('list', { name: /^Not available/ })).toHaveCount(0)
    } else {
      await expect(gridCell(page, 'teo', dayOf(0))).toBeVisible()
      await expect(page.locator('td[data-away]')).toHaveCount(0)
    }
    await page.screenshot({ path: testInfo.outputPath('cancelled.png') })
  })

  // Lane 10.
  test.describe('through the API', () => {
    test.use({ allowedConsoleErrors: [/status of 403/] })

    test('a staff member cannot approve their own request', async ({ page }, testInfo) => {
      await seedTimeOff({ id: 'off-self', person: 'teo', firstDay: dayOf(0), lastDay: dayOf(1), state: 'requested' })
      await openTimeOff(page, 'mine')
      await expect(page.getByRole('radio', { name: /Approvals/ })).toHaveCount(0)
      const answer = await page.evaluate(async () => {
        const response = await fetch('/api/timeoff/off-self/approve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
        return { status: response.status, body: await response.json() }
      })
      expect(answer.status).toBe(403)
      expect(answer.body.error.code).toBe('forbidden')
      expect(await stateOf('off-self')).toBe('requested')
      await page.reload()
      await expect(page.getByTestId('request')).toContainText('Waiting')
      await page.screenshot({ path: testInfo.outputPath('self-approve.png') })
    })
  })
})

test.describe('time off, loading and failing', () => {
  test.use({ viewer: 'manager', allowedConsoleErrors: [/status of 500/] })

  test('each list shows a skeleton while it loads and a way to try again when it fails', async ({ page }) => {
    let fail = true
    await page.route('**/api/timeoff/*', async (route) => {
      if (!fail) return route.continue()
      await new Promise((resolve) => setTimeout(resolve, 400))
      await route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'Something went wrong. Try again.' } } })
    })
    await openTimeOff(page, 'approvals')
    await expect(page.getByTestId('approvals-loading')).toBeVisible()
    await expect(page.getByText('Requests could not load')).toBeVisible({ timeout: 15_000 })
    fail = false
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByText('Nothing to answer')).toBeVisible()

    fail = true
    await page.getByRole('radio', { name: 'My requests' }).check({ force: true })
    await expect(page.getByText('Your requests could not load')).toBeVisible({ timeout: 15_000 })
    fail = false
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByText('No time off requests')).toBeVisible()
  })
})
