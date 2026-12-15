import { contrastFailures } from './support/contrast.ts'
import {
  DEMO_BUSINESS,
  SECTIONS,
  expect,
  hasNoHorizontalScroll,
  overflowingElements,
  shellReady,
  test,
} from './support/test.ts'

test.describe('shell on a laptop', () => {
  test.skip(({ isMobile }) => isMobile, 'laptop layout')

  test('shows a sidebar that lists every enabled section, with nothing overflowing', async ({ page }) => {
    await page.goto('/')
    await shellReady(page)

    const sidebar = page.getByRole('navigation', { name: 'Sections' })
    await expect(sidebar).toHaveCount(1)
    // The demo starts with unread posts, so Announcements carries a count after its label.
    await expect(sidebar.getByRole('link')).toHaveText(SECTIONS.map((name) => (name === 'Announcements' ? /^Announcements\d/ : name)))
    await expect(sidebar.getByRole('link', { name: 'Today' })).toHaveAttribute('aria-current', 'page')

    expect(await hasNoHorizontalScroll(page)).toBe(true)
    expect(await overflowingElements(page)).toEqual([])
  })

  test('switches from sidebar to tab bar at 900px without a layout jump', async ({ page }) => {
    await page.goto('/')
    await shellReady(page)
    const sidebarLink = page.locator('aside').getByRole('link', { name: 'Schedule' })
    const tab = page.locator('nav:not(aside nav)').getByRole('link', { name: 'Schedule' })

    for (const width of [1440, 1180, 901, 900, 899, 640, 390]) {
      await page.setViewportSize({ width, height: 900 })
      const wide = width >= 900
      await expect(sidebarLink, `sidebar at ${width}px`).toBeVisible({ visible: wide })
      await expect(tab, `tab bar at ${width}px`).toBeVisible({ visible: !wide })
      await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeInViewport()
      expect(await hasNoHorizontalScroll(page), `no sideways scroll at ${width}px`).toBe(true)
      expect(await overflowingElements(page), `nothing off screen at ${width}px`).toEqual([])

      if (wide) {
        const sidebar = await page.locator('aside').boundingBox()
        const main = await page.locator('main').boundingBox()
        expect(main?.x, `content starts where the sidebar ends at ${width}px`).toBe(sidebar?.width)
      }
    }
  })
})

test.describe('shell on a phone', () => {
  test.skip(({ isMobile }) => !isMobile, 'phone layout')

  test('pins a tab bar to the bottom edge, clear of the home indicator, with no sideways scroll', async ({ page }) => {
    await page.goto('/')
    await shellReady(page)

    const tabbar = page.getByRole('navigation', { name: 'Sections' })
    await expect(tabbar).toHaveCount(1)
    // More carries a hidden note that Announcements, inside it, has something new.
    await expect(tabbar.getByRole('link')).toHaveText(['Today', 'Schedule', 'Time off', 'Trades', /^More/])

    const viewport = page.viewportSize()
    const box = await tabbar.boundingBox()
    expect(box && box.y + box.height).toBe(viewport?.height)
    expect(box?.width).toBe(viewport?.width)

    await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/)
    const homeIndicator = 34
    const devtools = await page.context().newCDPSession(page)
    await devtools.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: homeIndicator } })
    await expect(tabbar).toHaveCSS('padding-bottom', `${homeIndicator}px`)
    const raised = await tabbar.boundingBox()
    expect(raised && raised.y + raised.height, 'the bar still reaches the bottom edge').toBe(viewport?.height)

    for (const tab of await tabbar.getByRole('link').all()) {
      const target = await tab.boundingBox()
      expect(target?.height).toBeGreaterThanOrEqual(44)
      expect(target?.width).toBeGreaterThanOrEqual(44)
      expect(target && target.y + target.height, 'tabs stay above the home indicator').toBeLessThanOrEqual(
        (viewport?.height ?? 0) - homeIndicator,
      )
    }

    expect(await hasNoHorizontalScroll(page)).toBe(true)
    expect(await overflowingElements(page)).toEqual([])
  })

  test('keeps the last content clear of the tab bar', async ({ page }) => {
    await page.goto('/dev/ui')
    await shellReady(page)
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    const last = await page.getByRole('button', { name: 'Add the first one' }).boundingBox()
    const tabbar = await page.getByRole('navigation', { name: 'Sections' }).boundingBox()
    expect(last && last.y + last.height).toBeLessThanOrEqual(tabbar?.y ?? 0)
  })

  test('reaches the overflow sections through More', async ({ page }) => {
    await page.goto('/')
    await shellReady(page)
    const tabbar = page.getByRole('navigation', { name: 'Sections' })

    await tabbar.getByRole('link', { name: 'More' }).tap()
    await expect(page).toHaveURL(/\/more$/)
    const title = await page.getByRole('heading', { level: 1, name: 'More' }).boundingBox()
    expect(title?.y, 'a short page still starts right under the top bar').toBeLessThan(120)
    await expect(page.getByRole('main').getByRole('link')).toHaveText([
      'Hours',
      'Shift log',
      // Followed by the unread count, which the demo posts start with.
      /^Announcements/,
      'Handbook',
      'People',
      'Devices',
      'Settings',
    ])

    await page.getByRole('main').getByRole('link', { name: 'Handbook' }).tap()
    await expect(page.getByRole('heading', { level: 1, name: 'Handbook' })).toBeVisible()
    await expect(tabbar.getByRole('link', { name: 'More' })).toHaveAttribute('aria-current', 'page')
  })
})

test('takes the business name from the API and puts it in the page title', async ({ page }) => {
  const bootstrap = page.waitForResponse('**/api/bootstrap')
  await page.goto('/schedule')
  expect((await (await bootstrap).json()).business.name).toBe(DEMO_BUSINESS)
  await shellReady(page)
  await expect(page).toHaveTitle(`Schedule · ${DEMO_BUSINESS}`)
})

test('opens a deep link directly and again after a reload', async ({ page, request }) => {
  await page.goto('/schedule')
  await shellReady(page)
  await expect(page.getByRole('heading', { level: 1, name: 'Schedule' })).toBeVisible()

  await page.reload()
  await shellReady(page)
  await expect(page.getByRole('heading', { level: 1, name: 'Schedule' })).toBeVisible()

  const missing = await request.get('/api/nope')
  expect(missing.status()).toBe(404)
  expect(missing.headers()['content-type']).toContain('application/json')
  expect(await missing.json()).toMatchObject({ error: { code: 'not_found' } })
})

test('shows a not-found page for an address no section owns', async ({ page }) => {
  await page.goto('/no-such-place')
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible()
  await page.getByRole('link', { name: 'Go to Today' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible()
})

for (const scheme of ['light', 'dark'] as const) {
  test(`meets 4.5 to 1 text contrast in ${scheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    for (const path of ['/', '/more', '/settings', '/dev/ui']) {
      await page.goto(path)
      await shellReady(page)
      expect(await contrastFailures(page), `${path} in ${scheme} mode`).toEqual([])
    }

    await page.getByRole('button', { name: 'Show toast with undo' }).click()
    await expect(page.getByRole('region', { name: 'Notifications' }).getByText('Shift removed.')).toBeVisible()
    await page.getByRole('button', { name: 'Open dialog' }).click()
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Remove shift' })).toBeVisible()
    expect(await contrastFailures(page), `dialog and toast in ${scheme} mode`).toEqual([])
  })
}

test('follows the page colour scheme and lets the account sheet override it', async ({ page }) => {
  const openAccount = () => page.getByTestId('account-button').filter({ visible: true }).click()

  const canvas = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)

  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  await shellReady(page)
  const light = await canvas()
  await page.emulateMedia({ colorScheme: 'dark' })
  const dark = await canvas()
  expect(dark).not.toBe(light)

  await openAccount()
  await page.getByText('Light', { exact: true }).click()
  await expect(page.getByRole('radio', { name: 'Light' })).toBeChecked()
  expect(await canvas()).toBe(light)

  await page.reload()
  await shellReady(page)
  await openAccount()
  await expect(page.getByRole('radio', { name: 'Light' })).toBeChecked()
  expect(await canvas()).toBe(light)

  await page.getByText('Automatic', { exact: true }).click()
  expect(await canvas()).toBe(dark)
})

test('contrast check itself catches text that is too faint', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  await shellReady(page)
  await page.addStyleTag({ content: 'main p { color: #9a9a9a !important; }' })
  const failures = await contrastFailures(page)
  expect(failures.length).toBeGreaterThan(0)
  expect(failures.every((failure) => failure.ratio < 4.5)).toBe(true)
})
