import type { Page } from '@playwright/test'
import { expect, isPhone, shellReady, test } from './support/test.ts'

test.beforeEach(async ({ page }) => {
  await page.goto('/dev/ui')
  await shellReady(page)
})

test('a sheet fades in and out without sliding when reduced motion is on', async ({ page }, testInfo) => {
  test.skip(!isPhone(testInfo.project.name), 'the sheet slides only on a phone')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const sheet = page.getByRole('dialog', { name: 'Add a note' })
  const frames = page.evaluate(
    () =>
      new Promise<{ opacity: number; bottom: number }[]>((resolve) => {
        const samples: { opacity: number; bottom: number }[] = []
        const tick = () => {
          const dialog = document.querySelector('dialog[open]')
          if (dialog) {
            samples.push({ opacity: Number(getComputedStyle(dialog).opacity), bottom: dialog.getBoundingClientRect().bottom })
          }
          if (samples.length < 20) requestAnimationFrame(tick)
          else resolve(samples)
        }
        requestAnimationFrame(tick)
      }),
  )
  await page.getByRole('button', { name: 'Open sheet' }).first().click()
  const seen = await frames
  await expect(sheet).toBeVisible()
  const viewport = page.viewportSize()!
  expect(seen.some((frame) => frame.opacity > 0 && frame.opacity < 1), 'the sheet fades in').toBe(true)
  for (const frame of seen) expect(frame.bottom, 'the sheet does not slide').toBeCloseTo(viewport.height, 0)
})

test.describe('toast', () => {
  async function dismissAndSample(page: Page) {
    await page.getByRole('button', { name: 'Show toast', exact: true }).click()
    const toasts = page.getByRole('region', { name: 'Notifications' })
    await expect(toasts.getByText('Schedule published.')).toBeVisible()
    await page.waitForTimeout(400)
    const leaving = await toasts.getByRole('button', { name: 'Dismiss' }).evaluate(
      (button: HTMLButtonElement) =>
        new Promise<{ present: boolean; opacity: number; translate: string }>((resolve) => {
          const toast = button.parentElement!
          button.click()
          setTimeout(() => {
            const style = getComputedStyle(toast)
            resolve({ present: toast.isConnected, opacity: Number(style.opacity), translate: style.translate })
          }, 60)
        }),
    )
    await expect(toasts.getByText('Schedule published.')).toHaveCount(0)
    return leaving
  }

  test('fades and sinks away when dismissed, then is gone', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const leaving = await dismissAndSample(page)
    expect(leaving.present, 'still on screen just after dismissal').toBe(true)
    expect(leaving.opacity, 'fading').toBeLessThan(1)
    expect(leaving.opacity, 'fading').toBeGreaterThan(0)
    expect(Number.parseFloat(leaving.translate.split(' ')[1] ?? '0'), 'sinking').toBeGreaterThan(0)
  })

  test('only fades when reduced motion is on', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const leaving = await dismissAndSample(page)
    expect(leaving.present).toBe(true)
    expect(leaving.opacity, 'fading').toBeLessThan(1)
    expect(leaving.translate === 'none' || Number.parseFloat(leaving.translate.split(' ')[1] ?? '0') === 0, 'not moving').toBe(true)
  })
})
