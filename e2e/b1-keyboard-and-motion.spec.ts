import type { Page } from '@playwright/test'
import { SECTIONS, expect, isPhone, shellReady, test } from './support/test.ts'

interface Focused {
  name: string
  ringWidth: number
  ringStyle: string
  inView: boolean
  /** Inside the page's own content, not the shell. */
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
      inMain: element.closest('main') !== null,
    }
  })
}

/** Tabs to the next control of the shell, passing over whatever controls the page itself has. */
async function tabToShellControl(page: Page): Promise<Focused> {
  for (let step = 0; step < 200; step++) {
    const focused = await tabOnce(page)
    if (!focused.inMain) return focused
  }
  throw new Error('Tabbing never left the page content')
}

test('gives every control a visible focus ring, in reading order', async ({ page }, testInfo) => {
  // On a phone the page comes before the tab bar. The page's own controls are passed over,
  // so the test holds whatever the page shows.
  await page.goto('/')
  await shellReady(page)

  const expected = isPhone(testInfo.project.name)
    ? ['Skip to content', 'Account: Rowan Vale', 'Today', 'Schedule', 'Time off', 'Trades', 'More']
    : ['Skip to content', ...SECTIONS, 'RRowan ValeOwner']

  const visited: string[] = []
  for (const name of expected) {
    const focused = await tabToShellControl(page)
    // A navigation entry with an unread count reads its label first, then the count.
    visited.push(focused.name.startsWith(name) ? name : focused.name)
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

test('moves nothing when reduced motion is on, and only fades', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/dev/ui')
  await shellReady(page)

  // A fade changes nothing's place on screen, so it stays. Everything else is cut to 1 ms.
  const fades = ['opacity', 'background-color', 'display', 'overlay']

  const longestRunning = () =>
    page.evaluate((allowed) => {
      const durations = document.getAnimations().map((animation) => {
        if (animation instanceof CSSTransition && allowed.includes(animation.transitionProperty)) return 0
        return Number(animation.effect?.getComputedTiming().endTime ?? 0)
      })
      return Math.max(0, ...durations)
    }, fades)

  const longestDeclared = () =>
    page.evaluate((allowed) => {
      const toMs = (part: string) => Number.parseFloat(part) * (part.trim().endsWith('ms') ? 1 : 1000)
      let longest = 0
      for (const element of document.querySelectorAll('*')) {
        for (const pseudo of [undefined, '::before', '::after', '::backdrop']) {
          const style = getComputedStyle(element, pseudo)
          const properties = style.transitionProperty.split(',').map((part) => part.trim())
          const durations = style.transitionDuration.split(',')
          properties.forEach((property, index) => {
            if (!allowed.includes(property)) longest = Math.max(longest, toMs(durations[index % durations.length] ?? '0s'))
          })
          for (const part of style.animationDuration.split(',')) longest = Math.max(longest, toMs(part))
        }
      }
      return longest
    }, fades)

  expect(await longestDeclared(), 'declared durations on the components page').toBeLessThanOrEqual(1)

  await page.getByRole('button', { name: 'Open dialog' }).click()
  expect(await longestRunning(), 'opening a dialog').toBeLessThanOrEqual(1)
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  expect(await longestDeclared(), 'declared durations with a dialog open').toBeLessThanOrEqual(1)
  const fade = await dialog.evaluate((element) => Number.parseFloat(getComputedStyle(element).transitionDuration) * 1000)
  expect(fade, 'the dialog still cross-fades').toBeGreaterThan(100)
  await page.keyboard.press('Escape')
  expect(await longestRunning(), 'closing a dialog').toBeLessThanOrEqual(1)
  await expect(dialog).toBeHidden()

  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Schedule' }).click()
  expect(await longestRunning(), 'changing page').toBeLessThanOrEqual(1)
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
