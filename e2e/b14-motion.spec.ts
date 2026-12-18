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
