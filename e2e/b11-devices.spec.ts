import { enrolThisBrowser, enterPin, openingEveryDay, PINS, pinDialog, setPinAs, tickBox } from './support/devices.ts'
import { PEOPLE } from './support/schedule.ts'
import { scheduleToday, TODAY } from './support/tasks.ts'
import { APP_URL, DEMO_ACCOUNTS, expect, resetDatabase, shellReady, signInAs, sql, test } from './support/test.ts'

const ITEM = 'Lights and music on'

async function doneBy(label: string): Promise<{ by: unknown; device: unknown }> {
  const [row] = await sql(
    `SELECT i.done_by, (SELECT device_id FROM audit_event WHERE action = 'checklist_item.ticked' AND entity_id = i.id ORDER BY id DESC LIMIT 1)
     FROM checklist_run_item i JOIN checklist_run r ON r.id = i.run_id WHERE r.date = '${TODAY}' AND i.label = '${label}'`,
  )
  return { by: row?.[0] ?? null, device: row?.[1] ?? null }
}

test.describe('ticking on a personal session', () => {
  test.use({ startFrom: 'demo', viewer: 'staff' })
  test.afterAll(() => resetDatabase('demo'))

  // Lane 1.
  test('never asks for a PIN', async ({ page }, testInfo) => {
    await openingEveryDay()
    await scheduleToday('teo')
    await page.goto('/')
    await shellReady(page)
    await tickBox(page, ITEM).click()
    await expect(tickBox(page, ITEM)).toBeChecked()
    await expect(pinDialog(page)).toBeHidden()
    await expect.poll(async () => (await doneBy(ITEM)).by).toBe(PEOPLE.teo.id)
    expect((await doneBy(ITEM)).device).toBeNull()
    await page.screenshot({ path: testInfo.outputPath('tick-regression.png') })
  })
})

test.describe('a shared store tablet', () => {
  test.use({
    startFrom: 'demo',
    viewer: 'manager',
    hasTouch: true,
    // One pattern: a two-item array here would read as a value and its options.
    allowedConsoleErrors: [/status of (401|403|429)/],
  })
  test.afterAll(() => resetDatabase('demo'))
  test.skip(({ isMobile }) => isMobile, 'tablet lanes run once, at tablet sizes')

  test.beforeEach(async ({ browser }) => {
    await openingEveryDay()
    await scheduleToday('teo')
    await setPinAs(browser, DEMO_ACCOUNTS.staff, PINS.teo)
  })

  test.describe('in landscape', () => {
    test.use({ viewport: { width: 1024, height: 768 } })

    // Lane 2.
    test('stays signed in, asks for a PIN at a tick, and records the tick under that person', async ({ page }, testInfo) => {
      await enrolThisBrowser(page)
      await expect(page.getByTestId('device-bar')).toContainText('Main Street')

      await page.reload()
      await shellReady(page)
      await expect(page.getByTestId('device-bar')).toBeVisible()

      await tickBox(page, ITEM).click()
      await expect(pinDialog(page)).toBeVisible()
      await expect(pinDialog(page).getByRole('button', { name: PEOPLE.imani.name })).toBeHidden()
      await enterPin(page, PEOPLE.teo.name, PINS.teo)
      await expect(pinDialog(page)).toBeHidden()
      await expect(tickBox(page, ITEM)).toBeChecked()
      await expect(page.getByTestId('device-bar')).toContainText(`Working as ${PEOPLE.teo.name}`)
      await expect.poll(async () => (await doneBy(ITEM)).by).toBe(PEOPLE.teo.id)
      expect((await doneBy(ITEM)).device).not.toBeNull()
      await page.screenshot({ path: testInfo.outputPath('device-tick.png') })

      await page.getByRole('button', { name: 'Done' }).click()
      await expect(page.getByTestId('device-bar')).toContainText('Tick something to enter your PIN')
    })

    // Lane 4.
    test('locks a name after five wrong PINs, and refuses the right one until the lockout ends', async ({ page }, testInfo) => {
      await enrolThisBrowser(page)
      await tickBox(page, ITEM).click()
      const dialog = pinDialog(page)
      await dialog.getByRole('button', { name: PEOPLE.teo.name }).click()
      for (let attempt = 1; attempt <= 5; attempt++) {
        for (const digit of '9999') await dialog.getByRole('button', { name: digit, exact: true }).click()
        await dialog.getByRole('button', { name: 'OK', exact: true }).click()
        await expect(dialog.getByRole('alert')).toContainText(attempt < 5 ? 'not right' : 'Too many wrong PINs')
      }
      for (const digit of PINS.teo) await dialog.getByRole('button', { name: digit, exact: true }).click()
      await dialog.getByRole('button', { name: 'OK', exact: true }).click()
      await expect(dialog.getByRole('alert')).toContainText('Too many wrong PINs')
      expect((await doneBy(ITEM)).by).toBeNull()
      await page.screenshot({ path: testInfo.outputPath('pin-lockout.png') })

      await sql(`UPDATE person SET pin_locked_until = '2000-01-01T00:00:00.000Z' WHERE id = '${PEOPLE.teo.id}'`)
      for (const digit of PINS.teo) await dialog.getByRole('button', { name: digit, exact: true }).click()
      await dialog.getByRole('button', { name: 'OK', exact: true }).click()
      await expect(dialog).toBeHidden()
      await expect.poll(async () => (await doneBy(ITEM)).by).toBe(PEOPLE.teo.id)
    })

    // Lane 5.
    test('shows no settings or hours, and the Worker refuses them', async ({ page }, testInfo) => {
      await enrolThisBrowser(page)
      const sections = page.getByRole('navigation', { name: 'Sections' }).filter({ visible: true })
      await expect(sections.getByRole('link', { name: 'Today' })).toBeVisible()
      await expect(sections.getByRole('link', { name: 'Schedule' })).toBeVisible()
      await expect(sections.getByRole('link', { name: 'Handbook' })).toBeVisible()
      for (const hidden of ['Settings', 'Hours', 'People', 'Devices', 'Time off', 'Announcements']) {
        await expect(sections.getByRole('link', { name: hidden })).toHaveCount(0)
      }
      for (const path of ['/api/settings', '/api/hours', '/api/people', '/api/devices']) {
        expect((await page.request.get(path)).status(), path).toBe(403)
      }
      await page.goto('/settings')
      await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath('device-limits.png') })
    })

    // Lane 6.
    test('is signed out on its next request once a manager removes it from another browser', async ({ page, browser }, testInfo) => {
      await enrolThisBrowser(page)
      const other = await browser.newContext({ baseURL: APP_URL })
      try {
        const managerPage = await other.newPage()
        await signInAs(managerPage, 'manager')
        await managerPage.goto('/devices')
        await managerPage.getByRole('button', { name: 'Remove Counter tablet' }).click()
        await managerPage.getByRole('dialog').getByRole('button', { name: 'Remove device' }).click()
        await expect(managerPage.getByRole('list', { name: 'Shared devices' })).toBeHidden()
      } finally {
        await other.close()
      }
      expect((await page.request.get('/api/tasks/today')).status()).toBe(401)
      await page.reload()
      await page.waitForURL('**/sign-in')
      await page.screenshot({ path: testInfo.outputPath('device-revoked.png') })
    })

    test('never signs a person in on the tablet, and says how to free it', async ({ page }, testInfo) => {
      await enrolThisBrowser(page)
      await sql("UPDATE business SET modules = (SELECT json_group_array(value) FROM json_each(modules) WHERE value != 'shared_devices')")
      await page.reload()
      await page.waitForURL('**/sign-in')
      await page.getByRole('button', { name: 'Continue with Google' }).click()
      await page.waitForURL('**/sign-in?error=shared_device')
      await expect(page.getByRole('alert')).toContainText('removes it under Devices')
      expect((await page.context().cookies()).map((cookie) => cookie.name)).not.toContain('backroom_session')
      for (const [name, size] of [
        ['laptop', { width: 1440, height: 900 }],
        ['tablet', { width: 820, height: 1180 }],
        ['phone', { width: 390, height: 844 }],
      ] as const) {
        await page.setViewportSize(size)
        await page.screenshot({ path: testInfo.outputPath(`device-sign-in-${name}.png`) })
      }
    })

    // Lane 7.
    test('asks for a PIN again once the entry has lasted its minute', async ({ page }, testInfo) => {
      await enrolThisBrowser(page)
      await tickBox(page, ITEM).click()
      await enterPin(page, PEOPLE.teo.name, PINS.teo)
      await expect.poll(async () => (await doneBy(ITEM)).by).toBe(PEOPLE.teo.id)

      // A minute of nobody touching the tablet, for the Worker and for the page.
      await sql("UPDATE device SET acting_until = '2000-01-01T00:00:00.000Z'")
      await tickBox(page, ITEM).click()
      await expect(pinDialog(page)).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath('pin-timeout.png') })
      await pinDialog(page).getByRole('button', { name: 'Close' }).click()
      await expect(tickBox(page, ITEM)).toBeChecked()
      expect((await doneBy(ITEM)).by).toBe(PEOPLE.teo.id)
    })
  })

  test.describe('in portrait', () => {
    test.use({ viewport: { width: 820, height: 1180 } })

    test('fits the keypad on screen with keys large enough to tap', async ({ page }) => {
      await enrolThisBrowser(page)
      await tickBox(page, ITEM).click()
      await pinDialog(page).getByRole('button', { name: PEOPLE.teo.name }).click()
      for (const key of ['1', '5', '9', '0', 'OK']) {
        const box = await pinDialog(page).getByRole('button', { name: key, exact: true }).boundingBox()
        expect(box, key).not.toBeNull()
        expect(box?.width ?? 0, key).toBeGreaterThanOrEqual(44)
        expect(box?.height ?? 0, key).toBeGreaterThanOrEqual(44)
        expect((box?.y ?? 0) + (box?.height ?? 0), key).toBeLessThanOrEqual(1180)
      }
      await expect(pinDialog(page).getByTestId('pin-input')).toHaveAttribute('type', 'password')
    })
  })
})
