import type { Locator } from '@playwright/test'
import { expect, isPhone, shellReady, test } from './support/test.ts'

test.beforeEach(async ({ page }) => {
  await page.goto('/dev/ui')
  await shellReady(page)
})

test('a focused field is never hidden under the phone bars', async ({ page }, testInfo) => {
  test.skip(!isPhone(testInfo.project.name), 'the bars are the phone layout')
  const field = page.getByRole('main').getByRole('textbox').first()
  const bars = async () => {
    const box = await field.boundingBox()
    const topbar = await page.getByTestId('business-name').filter({ visible: true }).evaluate((element) => element.closest('header')!.getBoundingClientRect().bottom)
    const tabbar = await page.getByRole('navigation', { name: 'Sections' }).boundingBox()
    if (!box || !tabbar) throw new Error('Missing a box')
    return { top: box.y, bottom: box.y + box.height, topbar, tabbar: tabbar.y }
  }

  await field.evaluate((element) => {
    window.scrollBy(0, element.getBoundingClientRect().top - (window.innerHeight - 20))
    ;(document.activeElement as HTMLElement | null)?.blur()
  })
  await field.focus()
  const low = await bars()
  expect(low.bottom, 'clear of the tab bar').toBeLessThanOrEqual(low.tabbar)

  await field.evaluate((element) => {
    window.scrollBy(0, element.getBoundingClientRect().top - 10)
    ;(element as HTMLElement).blur()
  })
  await field.focus()
  const high = await bars()
  expect(high.top, 'clear of the top bar').toBeGreaterThanOrEqual(high.topbar)
})

test.describe('touch targets', () => {
  /** True when a tap a few pixels outside the visible edge still lands on the control. */
  async function hitsJustOutside(locator: Locator): Promise<{ height: number; above: boolean; below: boolean }> {
    return locator.evaluate((element) => {
      const box = element.getBoundingClientRect()
      const x = box.left + box.width / 2
      const hit = (y: number) => document.elementFromPoint(x, y)?.closest('button') === element
      return { height: box.height, above: hit(box.top - 3), below: hit(box.bottom + 3) }
    })
  }

  test('a small button keeps its size but takes a full-size tap on a phone', async ({ page }, testInfo) => {
    test.skip(!isPhone(testInfo.project.name), 'touch targets grow on touch screens')
    const small = page.getByRole('button', { name: 'Small', exact: true })
    await small.scrollIntoViewIfNeeded()
    const result = await hitsJustOutside(small)
    expect(result.height, 'looks small').toBeLessThan(44)
    expect(result.above && result.below, 'a tap just outside still lands on it').toBe(true)
  })

  test('a toast action takes a full-size tap', async ({ page }, testInfo) => {
    test.skip(!isPhone(testInfo.project.name), 'touch targets grow on touch screens')
    await page.getByRole('button', { name: 'Show toast with undo' }).click()
    const undo = page.getByRole('region', { name: 'Notifications' }).getByRole('button', { name: 'Undo' })
    await expect(undo).toBeVisible()
    const result = await hitsJustOutside(undo)
    expect(result.above && result.below).toBe(true)
  })
})

test.describe('sidebar on a touch tablet', () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: false })

  test('gives every section link a full-size target', async ({ page }, testInfo) => {
    test.skip(isPhone(testInfo.project.name), 'the sidebar is the laptop layout')
    test.skip(!(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)), 'this browser does not report a coarse pointer')
    const links = page.getByRole('navigation', { name: 'Sections' }).getByRole('link')
    const heights = await links.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height))
    expect(heights.length).toBeGreaterThan(5)
    for (const height of heights) expect(height).toBeGreaterThanOrEqual(44)
  })
})
