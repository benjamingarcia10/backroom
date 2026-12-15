import type { Route } from '@playwright/test'
import { ACTING_HEADER } from '../src/shared/domain.ts'
import { enrolThisBrowser, enterPin, openingEveryDay, PINS, pinDialog, setPinAs, tickBox } from './support/devices.ts'
import { PEOPLE } from './support/schedule.ts'
import { scheduleToday, TODAY } from './support/tasks.ts'
import { DEMO_ACCOUNTS, expect, resetDatabase, sql, test } from './support/test.ts'

const ITEM = 'Lights and music on'
const TICKS = '**/api/tasks/checklist-items/**'

async function tickRecord(): Promise<{ doneBy: unknown; tickedBy: unknown[] }> {
  const [row] = await sql(`SELECT i.id, i.done_by FROM checklist_run_item i JOIN checklist_run r ON r.id = i.run_id WHERE r.date = '${TODAY}' AND i.label = '${ITEM}'`)
  const audits = await sql(`SELECT actor_person_id FROM audit_event WHERE action = 'checklist_item.ticked' AND entity_id = '${String(row?.[0])}'`)
  return { doneBy: row?.[1] ?? null, tickedBy: audits.map((audit) => audit[0]) }
}

test.describe('ticks on a shared tablet when the turn changes', () => {
  test.use({
    startFrom: 'demo',
    viewer: 'manager',
    hasTouch: true,
    viewport: { width: 820, height: 1180 },
    allowedConsoleErrors: [/status of (401|403|409|429)|ERR_INTERNET_DISCONNECTED|Failed to fetch|Failed to load resource/],
  })
  test.afterAll(() => resetDatabase('demo'))
  test.skip(({ isMobile }) => isMobile, 'tablet lanes run once, at tablet sizes')

  test.beforeEach(async ({ browser }) => {
    await openingEveryDay()
    await scheduleToday('teo')
    await scheduleToday('priya')
    await setPinAs(browser, DEMO_ACCOUNTS.staff, PINS.teo)
    await setPinAs(browser, 'staff2@example.com', PINS.priya)
  })

  test('never records a tick held from one person’s turn under the next person, and tells the first', async ({ page }, testInfo) => {
    await page.clock.install()
    await enrolThisBrowser(page)
    const answered: Array<{ acting: string | undefined; status: number }> = []
    page.on('response', (response) => {
      if (response.url().includes('/api/tasks/checklist-items/')) answered.push({ acting: response.request().headers()[ACTING_HEADER], status: response.status() })
    })
    let held: Route | undefined
    const holding = new Promise<void>((resolve) => {
      void page.route(TICKS, (route) => {
        held = route
        resolve()
      })
    })

    await tickBox(page, ITEM).click()
    await enterPin(page, PEOPLE.teo.name, PINS.teo)
    await holding
    await expect(tickBox(page, ITEM)).toBeChecked()

    await page.clock.fastForward('01:05')
    const bar = page.getByTestId('device-bar')
    await expect(bar).toContainText('Tick something to enter your PIN')
    await expect(page.getByTestId('device-lost')).toContainText(`1 change by ${PEOPLE.teo.name} was not saved, because the turn ended first.`)
    await expect(tickBox(page, ITEM)).not.toBeChecked()
    for (const [name, size] of [
      ['tablet', { width: 820, height: 1180 }],
      ['phone', { width: 390, height: 844 }],
      ['laptop', { width: 1440, height: 900 }],
    ] as const) {
      await page.setViewportSize(size)
      await page.screenshot({ path: testInfo.outputPath(`device-tick-lost-${name}.png`) })
    }
    await page.setViewportSize({ width: 820, height: 1180 })
    // The Worker keeps real time, so the next PIN entry's end must not already be past on the page's clock.
    await page.clock.setSystemTime(Date.now())

    await page.getByRole('button', { name: 'Enter your PIN' }).click()
    await enterPin(page, PEOPLE.priya.name, PINS.priya)
    await expect(bar).toContainText(`Working as ${PEOPLE.priya.name}`)

    const late = page.waitForResponse(TICKS)
    await held?.continue()
    await page.unroute(TICKS)
    expect((await late).status()).toBe(409)
    await page.clock.fastForward('00:20')

    await expect(tickBox(page, ITEM)).not.toBeChecked()
    expect(answered).toEqual([{ acting: PEOPLE.teo.id, status: 409 }])
    expect(await tickRecord()).toEqual({ doneBy: null, tickedBy: [] })
    await page.screenshot({ path: testInfo.outputPath('device-tick-next-person.png') })
  })

  test('drops a failing tick when the turn ends, and no retry opens the PIN prompt', async ({ page }) => {
    await page.clock.install()
    await enrolThisBrowser(page)
    await page.route(TICKS, (route) => route.abort('internetdisconnected'))

    await tickBox(page, ITEM).click()
    await enterPin(page, PEOPLE.teo.name, PINS.teo)
    const row = page.getByTestId('tick-row').filter({ has: tickBox(page, ITEM) })
    await expect(row.getByRole('status')).toHaveText('Not saved yet. It will be sent again when you are back online.')

    await page.clock.fastForward('01:05')
    await expect(page.getByTestId('device-bar')).toContainText('Tick something to enter your PIN')
    await expect(page.getByTestId('device-lost')).toContainText(`1 change by ${PEOPLE.teo.name} was not saved`)

    let sentAfter = 0
    page.on('request', (request) => {
      if (request.url().includes('/api/tasks/checklist-items/')) sentAfter += 1
    })
    await page.unroute(TICKS)
    await page.clock.fastForward('00:40')
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(pinDialog(page)).toBeHidden()
    await expect(tickBox(page, ITEM)).not.toBeChecked()
    expect(sentAfter).toBe(0)
    expect(await tickRecord()).toEqual({ doneBy: null, tickedBy: [] })
  })

  test('says when a turn reaches its limit, and asks for the PIN again only when tapped', async ({ page }, testInfo) => {
    await page.clock.install()
    await enrolThisBrowser(page)
    // A turn that ends with this PIN entry's first minute stands in for one kept busy for its whole limit.
    await page.route('**/api/device/unlock', async (route) => {
      const response = await route.fetch()
      const body = (await response.json()) as { acting: { until: string; turnEnds: string } }
      await route.fulfill({ response, json: { acting: { ...body.acting, turnEnds: body.acting.until } } })
    })
    await tickBox(page, ITEM).click()
    await enterPin(page, PEOPLE.teo.name, PINS.teo)
    await expect.poll(async () => (await tickRecord()).doneBy).toBe(PEOPLE.teo.id)
    await expect(page.getByTestId('tick-row').filter({ has: tickBox(page, ITEM) })).toContainText(`${PEOPLE.teo.name} at`)

    await page.clock.fastForward('01:05')
    const notice = page.getByTestId('device-lost')
    await expect(notice).toContainText(`${PEOPLE.teo.name}’s turn reached its 20 minute limit.`)
    await expect(pinDialog(page)).toBeHidden()
    await expect(tickBox(page, ITEM)).toBeChecked()
    for (const [name, size] of [
      ['tablet', { width: 820, height: 1180 }],
      ['phone', { width: 390, height: 844 }],
      ['laptop', { width: 1440, height: 900 }],
    ] as const) {
      await page.setViewportSize(size)
      await page.screenshot({ path: testInfo.outputPath(`device-turn-limit-${name}.png`) })
    }
    await notice.getByRole('button', { name: 'Enter PIN again' }).click()
    await expect(pinDialog(page)).toBeVisible()
  })
})
