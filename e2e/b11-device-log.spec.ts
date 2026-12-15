import type { Page, Route } from '@playwright/test'
import { ACTING_HEADER } from '../src/shared/domain.ts'
import { enrolThisBrowser, enterPin, PINS, setPinAs } from './support/devices.ts'
import { PEOPLE } from './support/schedule.ts'
import { scheduleToday, TODAY } from './support/tasks.ts'
import { DEMO_ACCOUNTS, expect, resetDatabase, sql, test } from './support/test.ts'

const NOTE = 'Back door sticks, lift it as you lock'
const shiftLog = (page: Page) => page.getByRole('region', { name: 'Shift log' })

test.describe('the shift log on a shared tablet', () => {
  test.use({
    startFrom: 'demo',
    viewer: 'manager',
    hasTouch: true,
    viewport: { width: 820, height: 1180 },
    allowedConsoleErrors: [/status of (401|403|409|429)/],
  })
  test.afterAll(() => resetDatabase('demo'))
  test.skip(({ isMobile }) => isMobile, 'tablet lanes run once, at tablet sizes')

  test.beforeEach(async ({ browser }) => {
    await scheduleToday('teo')
    await scheduleToday('priya')
    await setPinAs(browser, DEMO_ACCOUNTS.staff, PINS.teo)
    await setPinAs(browser, 'staff2@example.com', PINS.priya)
  })

  test('shows no trades and no manager log, and never asks for the trades count', async ({ page }, testInfo) => {
    await enrolThisBrowser(page)
    const asked: string[] = []
    page.on('request', (request) => {
      if (request.url().includes('/api/trades')) asked.push(request.url())
    })
    await page.reload()
    await expect(page.getByTestId('device-bar')).toBeVisible()
    const sections = page.getByRole('navigation', { name: 'Sections' }).filter({ visible: true })
    await expect(sections.getByRole('link', { name: 'Today' })).toBeVisible()
    for (const hidden of ['Trades', 'Shift log']) await expect(sections.getByRole('link', { name: hidden })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Enter your PIN' })).toBeVisible()
    for (const path of ['/trades', '/log']) {
      await page.goto(path)
      await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
    }
    for (const path of ['/api/trades', '/api/trades/count', '/api/log/day?date=2026-01-01', '/api/log/fields']) {
      expect((await page.request.get(path)).status(), path).toBe(403)
    }
    expect(asked).toEqual([])
    await page.screenshot({ path: testInfo.outputPath('device-nav.png') })
  })

  test('fills in the acting person’s log with the phone’s save states', async ({ page }, testInfo) => {
    await enrolThisBrowser(page)
    await page.getByRole('button', { name: 'Enter your PIN' }).click()
    await enterPin(page, PEOPLE.teo.name, PINS.teo)
    const count = shiftLog(page).getByLabel('Customers served')
    await count.fill('41')
    await count.blur()
    await expect(shiftLog(page).getByTestId('log-status')).toContainText('Saved Customers served.')
    await expect
      .poll(async () => (await sql(`SELECT value FROM log_entry WHERE person_id = '${PEOPLE.teo.id}' AND date = '${TODAY}' AND field_id = 'log-demo-customers' AND updated_by = '${PEOPLE.teo.id}'`))[0]?.[0])
      .toBe('41')
    for (const [name, size] of [
      ['tablet', { width: 820, height: 1180 }],
      ['phone', { width: 390, height: 844 }],
      ['laptop', { width: 1440, height: 900 }],
    ] as const) {
      await page.setViewportSize(size)
      await page.screenshot({ path: testInfo.outputPath(`device-log-${name}.png`), fullPage: true })
    }
  })

  test('never shows or sends one person’s unsaved note as the next person’s, and tells the first person', async ({ page }, testInfo) => {
    const sent: Array<{ acting: string | undefined; personId: unknown }> = []
    page.on('request', (request) => {
      if (request.url().includes('/api/log/') && request.method() !== 'GET') {
        sent.push({ acting: request.headers()[ACTING_HEADER], personId: (request.postDataJSON() as { personId?: unknown }).personId })
      }
    })
    await enrolThisBrowser(page)
    await page.getByRole('button', { name: 'Enter your PIN' }).click()
    await enterPin(page, PEOPLE.teo.name, PINS.teo)
    await expect(page.getByTestId('device-bar')).toContainText(`Working as ${PEOPLE.teo.name}`)

    let held: Route | undefined
    const holding = new Promise<void>((resolve) => {
      void page.route('**/api/log/entries', (route) => {
        held = route
        resolve()
      })
    })
    const notes = shiftLog(page).getByLabel('Notes for the next shift')
    await notes.fill(NOTE)
    await notes.blur()
    await holding

    await page.getByRole('button', { name: 'Done' }).click()
    const unsaved = page.getByRole('dialog', { name: '1 change is not saved yet' })
    await expect(unsaved).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('device-log-unsaved.png') })
    await unsaved.getByRole('button', { name: 'Finish without saving' }).click()
    await expect(page.getByTestId('device-bar')).toContainText('Tick something to enter your PIN')

    await page.getByRole('button', { name: 'Enter your PIN' }).click()
    await enterPin(page, PEOPLE.priya.name, PINS.priya)
    await expect(page.getByTestId('device-bar')).toContainText(`Working as ${PEOPLE.priya.name}`)
    await expect(shiftLog(page).getByLabel('Notes for the next shift')).toBeVisible()
    await expect(shiftLog(page).getByLabel('Notes for the next shift')).not.toHaveValue(NOTE)

    const late = page.waitForResponse('**/api/log/entries')
    await held?.continue()
    await page.unroute('**/api/log/entries')
    expect((await late).status()).toBe(409)
    await expect(shiftLog(page).getByLabel('Notes for the next shift')).not.toHaveValue(NOTE)
    expect(await sql(`SELECT person_id FROM log_entry WHERE value LIKE '%Back door sticks%'`)).toEqual([])
    expect(sent).toEqual([{ acting: PEOPLE.teo.id, personId: PEOPLE.teo.id }])
    await page.screenshot({ path: testInfo.outputPath('device-log-next-person.png') })
  })

  test('says what was lost when a turn runs out with a change unsaved', async ({ page }) => {
    await page.clock.install()
    await enrolThisBrowser(page)
    await page.getByRole('button', { name: 'Enter your PIN' }).click()
    await enterPin(page, PEOPLE.teo.name, PINS.teo)
    await page.route('**/api/log/entries', () => {})
    const notes = shiftLog(page).getByLabel('Notes for the next shift')
    await notes.fill(NOTE)
    await notes.blur()

    await page.clock.fastForward('01:05')
    await expect(page.getByTestId('device-bar')).toContainText('Tick something to enter your PIN')
    await expect(page.getByTestId('device-lost')).toContainText(`1 change to ${PEOPLE.teo.name}’s shift log was not saved`)
  })
})
