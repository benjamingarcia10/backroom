import type { Page } from '@playwright/test'
import { expect, hasNoHorizontalScroll, overflowingElements, shellReady, test } from './support/test.ts'

/*
 * The phone's text size setting scales rem. 310% is the largest iOS accessibility size.
 * The pages are measured with every disclosure open, so what folds away is checked too.
 */
const SIZES = ['200%', '310%']

/** Every section the owner can reach: the tabs, and the rest listed on More. */
async function sectionPaths(page: Page): Promise<string[]> {
  await page.goto('/more')
  await shellReady(page)
  const links = page.getByRole('navigation', { name: 'Sections' }).filter({ visible: true }).or(page.getByRole('main')).getByRole('link')
  const paths = await links.evaluateAll((anchors) => anchors.map((anchor) => new URL((anchor as HTMLAnchorElement).href).pathname))
  return [...new Set(paths)]
}

async function setTextSize(page: Page, size: string): Promise<void> {
  await page.evaluate((value) => {
    document.documentElement.style.setProperty('font-size', value, 'important')
    for (const details of document.querySelectorAll('details')) details.open = true
  }, size)
}

async function dialogFits(page: Page, name: string): Promise<void> {
  const dialog = page.getByRole('dialog', { name })
  await expect(dialog).toBeVisible()
  const width = await dialog.evaluate((element) => ({ scroll: element.scrollWidth, client: element.clientWidth }))
  expect(width.scroll, `${name} is no wider than itself`).toBeLessThanOrEqual(width.client)
  expect(await overflowingElements(page), `nothing in ${name} runs off the screen`).toEqual([])
}

test.describe('at a large text size the phone pages reflow to the screen', () => {
  test.use({ startFrom: 'demo', viewer: 'owner' })
  test.skip(({ isMobile }) => !isMobile, 'the phone layout')

  for (const size of SIZES) {
    test(`every page at ${size}`, async ({ page }) => {
      const paths = await sectionPaths(page)
      expect(paths, 'the tabs and More list every section').toHaveLength(12)
      for (const path of paths) {
        await page.goto(path)
        await shellReady(page)
        await page.waitForLoadState('networkidle')
        await setTextSize(page, size)
        expect(await hasNoHorizontalScroll(page), `${path} has no sideways scroll at ${size}`).toBe(true)
        expect(await overflowingElements(page), `nothing on ${path} runs off the screen at ${size}`).toEqual([])
      }
    })

    test(`the shift editor and a settings sheet at ${size}`, async ({ page }) => {
      await page.goto('/schedule')
      await shellReady(page)
      await setTextSize(page, size)
      await page.getByRole('button', { name: 'Add shift', exact: true }).click()
      await dialogFits(page, 'Add a shift')

      await page.goto('/settings')
      await shellReady(page)
      await setTextSize(page, size)
      await page.getByRole('list', { name: 'Locations' }).getByRole('button', { name: /Main Street/ }).click()
      await dialogFits(page, 'Main Street')
    })
  }
})
