import type { Page } from '@playwright/test'
import { PINS, setPinAs } from './support/devices.ts'
import { DEMO_ACCOUNTS, DEMO_BUSINESS, expect, resetDatabase, shellReady, test } from './support/test.ts'

async function openAccount(page: Page) {
  await page.getByTestId('account-button').filter({ visible: true }).click()
  return page.getByRole('dialog').first()
}

test.describe('a person’s own PIN', () => {
  test.use({ startFrom: 'demo', viewer: 'staff' })
  test.afterAll(() => resetDatabase('demo'))

  // Lane 3.
  test('is set from the account sheet with a number pad, and never shown in clear', async ({ page, isMobile }, testInfo) => {
    test.skip(!isMobile, 'phone lane')
    await page.goto('/')
    await shellReady(page)
    const account = await openAccount(page)
    await account.getByRole('button', { name: 'Set a PIN' }).click()
    const sheet = page.getByRole('dialog', { name: 'Set your PIN' })
    const field = sheet.getByLabel('PIN')
    await expect(field).toHaveAttribute('type', 'password')
    await expect(field).toHaveAttribute('inputmode', 'numeric')
    await field.fill('5207')
    await expect(sheet.getByText('5207')).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('pin-set-phone.png') })
    await sheet.getByRole('button', { name: 'Save PIN' }).click()
    await expect(sheet).toBeHidden()
    await expect(page.getByTestId('pin-status')).toContainText('Your PIN is set')
  })

  test('refuses a PIN that is too easy to guess before sending it', async ({ page }) => {
    await page.goto('/')
    await shellReady(page)
    const account = await openAccount(page)
    await account.getByRole('button', { name: /PIN/ }).click()
    const sheet = page.getByRole('dialog', { name: /your PIN/ })
    await sheet.getByLabel('PIN').fill('1234')
    await sheet.getByRole('button', { name: 'Save PIN' }).click()
    await expect(sheet.getByText('too easy to guess')).toBeVisible()
  })

  // Lane 10, as the operator ruled: a device asks for a name first, so a PIN another person uses is taken like any other.
  test('takes a PIN another person already uses, and says nothing about theirs', async ({ page, browser, isMobile }, testInfo) => {
    test.skip(!isMobile, 'phone lane')
    await setPinAs(browser, DEMO_ACCOUNTS.manager, PINS.imani)
    await page.goto('/')
    await shellReady(page)
    const account = await openAccount(page)
    await account.getByRole('button', { name: /PIN/ }).click()
    const sheet = page.getByRole('dialog', { name: /your PIN/ })
    await sheet.getByLabel('PIN').fill(PINS.imani)
    await sheet.getByRole('button', { name: 'Save PIN' }).click()
    await expect(sheet).toBeHidden()
    await expect(page.getByTestId('pin-status')).toContainText('Your PIN is set')
    await expect(page.getByText(/already|someone else/i)).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('pin-duplicate.png') })
  })
})

test.describe('installing to a home screen', () => {
  // Lane 8.
  test('offers a manifest that opens standalone under the business name and theme colour', async ({ page, isMobile }, testInfo) => {
    test.skip(!isMobile, 'emulated Android phone')
    await page.goto('/')
    await shellReady(page)
    const href = await page.locator('link[rel="manifest"]').getAttribute('href')
    expect(href).toBe('/api/manifest')
    const manifest = (await (await page.request.get(href ?? '')).json()) as Record<string, unknown>
    const themeColor = await page.locator('meta[name="theme-color"][media="(prefers-color-scheme: light)"]').getAttribute('content')
    expect(manifest).toMatchObject({ name: DEMO_BUSINESS, display: 'standalone', start_url: '/', theme_color: themeColor })
    for (const icon of manifest.icons as Array<{ src: string }>) {
      const response = await page.request.get(icon.src)
      expect(response.status(), icon.src).toBe(200)
      expect(response.headers()['content-type'], icon.src).toContain('image/png')
    }
    expect(await page.evaluate(() => navigator.serviceWorker.getRegistrations().then((list) => list.length))).toBe(0)
    const account = await openAccount(page)
    await expect(account.getByTestId('install-hint')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('install-android.png') })
  })

  // Lane 9.
  test('keeps content clear of the notch and the home indicator', async ({ page, isMobile }, testInfo) => {
    test.skip(!isMobile, 'emulated iPhone')
    await page.goto('/')
    await shellReady(page)
    await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute('content', 'yes')
    await expect(page.locator('meta[name="apple-mobile-web-app-status-bar-style"]')).toHaveAttribute('content', 'black-translucent')
    await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/)
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveCount(1)

    // An iPhone with a notch reports these insets; the browser here has none, so the test supplies them.
    const top = 59
    const bottom = 34
    await page.addStyleTag({ content: `:root { --safe-top: ${top}px; --safe-bottom: ${bottom}px; }` })
    const height = page.viewportSize()?.height ?? 0
    // The app's own chrome: a card's header inside the page scrolls, and may sit below the fold.
    const controls = page.locator(':is(header, nav):not(main *) :is(a, button)').filter({ visible: true })
    const count = await controls.count()
    expect(count).toBeGreaterThan(3)
    for (let index = 0; index < count; index++) {
      const box = await controls.nth(index).boundingBox()
      if (!box) continue
      expect(box.y, `control ${index} sits below the notch`).toBeGreaterThanOrEqual(top)
      expect(box.y + box.height, `control ${index} sits above the home indicator`).toBeLessThanOrEqual(height - bottom)
    }
    await page.screenshot({ path: testInfo.outputPath('install-ios.png') })
  })
})
