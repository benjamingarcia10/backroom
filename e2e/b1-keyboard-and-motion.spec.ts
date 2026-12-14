import type { Page } from '@playwright/test'
import { SECTIONS, expect, isPhone, shellReady, test } from './support/test.ts'

interface Focused {
  name: string
  ringWidth: number
  ringStyle: string
  inView: boolean
  /** True for the page's own controls, as opposed to the shell's. */
  inMain: boolean
}

async function tabOnce(page: Page): Promise<Focused> {
  await page.keyboard.press('Tab')
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement
    const style = getComputedStyle(element)
    const box = element.getBoundingClientRect()
    return {
      name: element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '',
      ringWidth: Number.parseFloat(style.outlineWidth),
      ringStyle: style.outlineStyle,
      inView: box.top >= 0 && box.bottom <= window.innerHeight && box.left >= 0 && box.right <= window.innerWidth,
      inMain: Boolean(element.closest('main')) && element.tagName !== 'MAIN',
    }
  })
}

test('gives every control a visible focus ring, in reading order', async ({ page }, testInfo) => {
  await page.goto('/')
  await shellReady(page)

  const expected = isPhone(testInfo.project.name)
    ? ['Skip to content', 'Account: Rowan Vale', 'Today', 'Schedule', 'Time off', 'Trades', 'More']
    : ['Skip to content', ...SECTIONS, 'RRowan ValeOwner']

  const visited: string[] = []
  for (const name of expected) {
    let focused = await tabOnce(page)
    // On a phone the tab bar follows the page, so the page's own controls come first. Each still needs a ring.
    while (focused.inMain && isPhone(testInfo.project.name)) {
      expect(focused.ringStyle, `${focused.name || 'a control on the page'} has a focus ring`).toBe('solid')
      focused = await tabOnce(page)
    }
    visited.push(focused.name)
    expect(focused.ringStyle, `${name} has a focus ring`).toBe('solid')
    expect(focused.ringWidth, `${name} has a focus ring at least 2px wide`).toBeGreaterThanOrEqual(2)
    expect(focused.inView, `${name} is on screen while focused`).toBe(true)
  }
  expect(visited).toEqual(expected)
})

test('skip link jumps past the navigation', async ({ page }) => {
  await page.goto('/')
  await shellReady(page)
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(page.locator('main')).toBeFocused()
})

test('moves focus to the new page heading after a page change', async ({ page }) => {
  await page.goto('/')
  await shellReady(page)
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Schedule' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Schedule' })).toBeFocused()
})

test('runs no transition longer than 1 ms when reduced motion is on', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/dev/ui')
  await shellReady(page)

  const longestAnimation = () =>
    page.evaluate(() => {
      const durations = document.getAnimations().map((animation) => {
        const timing = animation.effect?.getComputedTiming()
        return Number(timing?.endTime ?? 0)
      })
      return Math.max(0, ...durations)
    })

  const longestDeclared = () =>
    page.evaluate(() => {
      const toMs = (value: string) =>
        Math.max(0, ...value.split(',').map((part) => Number.parseFloat(part) * (part.trim().endsWith('ms') ? 1 : 1000)))
      let longest = 0
      for (const element of document.querySelectorAll('*')) {
        for (const pseudo of [undefined, '::before', '::after', '::backdrop']) {
          const style = getComputedStyle(element, pseudo)
          longest = Math.max(longest, toMs(style.transitionDuration), toMs(style.animationDuration))
        }
      }
      return longest
    })

  expect(await longestDeclared(), 'declared durations on the components page').toBeLessThanOrEqual(1)

  await page.getByRole('button', { name: 'Open dialog' }).click()
  expect(await longestAnimation(), 'opening a dialog').toBeLessThanOrEqual(1)
  await expect(page.getByRole('dialog')).toBeVisible()
  expect(await longestDeclared(), 'declared durations with a dialog open').toBeLessThanOrEqual(1)
  await page.keyboard.press('Escape')
  expect(await longestAnimation(), 'closing a dialog').toBeLessThanOrEqual(1)
  await expect(page.getByRole('dialog')).toBeHidden()

  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Schedule' }).click()
  expect(await longestAnimation(), 'changing page').toBeLessThanOrEqual(1)
  await expect(page.getByRole('heading', { level: 1, name: 'Schedule' })).toBeVisible()
  expect(await longestDeclared(), 'declared durations on the schedule page').toBeLessThanOrEqual(1)
})

test('animates a dialog when motion is welcome', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/dev/ui')
  await shellReady(page)
  await page.getByRole('button', { name: 'Open dialog' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  const seconds = await dialog.evaluate((element) =>
    Math.max(...getComputedStyle(element).transitionDuration.split(',').map((part) => Number.parseFloat(part))),
  )
  expect(seconds * 1000).toBeGreaterThan(100)
})
