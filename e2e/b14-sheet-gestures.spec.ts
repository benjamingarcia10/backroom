import type { Locator, Page } from '@playwright/test'
import { expect, isPhone, shellReady, test } from './support/test.ts'

test.beforeEach(async ({ page }) => {
  await page.goto('/dev/ui')
  await shellReady(page)
})

async function openSheet(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Open sheet' }).first().click()
  const sheet = page.getByRole('dialog', { name: 'Add a note' })
  await expect(sheet).toBeVisible()
  await expect.poll(() => restingGap(page, sheet), 'the sheet has finished rising').toBeLessThan(1)
  return sheet
}

/** How far the sheet's bottom edge sits below the bottom of the screen. Zero is at rest. */
async function restingGap(page: Page, sheet: Locator): Promise<number> {
  const box = await sheet.boundingBox()
  const viewport = page.viewportSize()
  if (!box || !viewport) return Number.POSITIVE_INFINITY
  return Math.abs(box.y + box.height - viewport.height)
}

async function headerPoint(sheet: Locator): Promise<{ x: number; y: number }> {
  const title = await sheet.getByRole('heading').boundingBox()
  if (!title) throw new Error('The sheet has no title box')
  return { x: title.x + title.width / 2, y: title.y + title.height / 2 }
}

/** Records the sheet's top edge every frame until it is no longer drawn, from before the finger lifts. */
async function recordTop(sheet: Locator) {
  await sheet.evaluate((dialog: HTMLDialogElement) => {
    const frames: { time: number; top: number }[] = []
    ;(window as unknown as { sheetFrames: typeof frames }).sheetFrames = frames
    const tick = (time: number) => {
      const box = dialog.getBoundingClientRect()
      if (box.height === 0 || frames.length >= 120) return
      frames.push({ time, top: box.top })
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  return () => sheet.page().evaluate(() => (window as unknown as { sheetFrames: { time: number; top: number }[] }).sheetFrames)
}

/**
 * One finger on the touch screen. Each event carries its own time, a frame
 * apart, so the speed the page measures is the speed the test meant and not
 * however long the test machine took between commands.
 */
function finger(page: Page) {
  const session = page.context().newCDPSession(page)
  let clock = 0
  let x = 0
  let y = 0
  const send = async (type: 'touchStart' | 'touchMove' | 'touchEnd') =>
    (await session).send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
      timestamp: clock,
    })
  return {
    async press(at: { x: number; y: number }) {
      clock = Math.max(clock, Date.now() / 1000)
      ;({ x, y } = at)
      await send('touchStart')
    },
    /** Moves by `distance` pixels down, negative for up, over `frames` frames. */
    async slide(distance: number, frames: number) {
      const from = y
      for (let frame = 1; frame <= frames; frame++) {
        clock += FRAME
        y = from + (distance * frame) / frames
        await send('touchMove')
      }
    },
    hold(milliseconds: number) {
      clock += milliseconds / 1000
    },
    async lift() {
      clock += FRAME
      await send('touchEnd')
    },
  }
}

const FRAME = 1 / 60

async function center(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox()
  if (!box) throw new Error('No box to touch')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

const top = (sheet: Locator) => sheet.evaluate((element) => element.getBoundingClientRect().top)

test.describe('sheet gestures on a phone', () => {
  test.beforeEach(({ page: _page }, testInfo) => {
    test.skip(!isPhone(testInfo.project.name), 'the drag gesture is for phones')
  })

  test('stays open when dragged, held still, then let go', async ({ page }) => {
    const sheet = await openSheet(page)
    const height = (await sheet.boundingBox())?.height ?? 0
    const touch = finger(page)

    await touch.press(await headerPoint(sheet))
    await touch.slide(height * 0.4, 4)
    touch.hold(300)
    await touch.lift()

    await expect.poll(() => restingGap(page, sheet), 'the sheet settles back to rest').toBeLessThan(1)
    await expect(sheet).toBeVisible()
  })

  test('closes after a short flick and slides out once, without jumping back', async ({ page }) => {
    const sheet = await openSheet(page)
    const rest = await top(sheet)
    const touch = finger(page)

    const frames = await recordTop(sheet)
    await touch.press(await headerPoint(sheet))
    await touch.slide(80, 5)
    await touch.lift()
    await expect(sheet).toBeHidden()

    const tops = await frames()
    for (let index = 1; index < tops.length; index++) {
      expect(tops[index]!.top, 'it only ever moves down').toBeGreaterThanOrEqual(tops[index - 1]!.top - 0.5)
    }
    const bottom = page.viewportSize()?.height ?? 0
    const released = tops.find((frame) => frame.top >= rest + 75)
    const gone = tops.find((frame) => frame.top >= bottom - 1)
    expect(released && gone && gone.time - released.time, 'it is off the screen soon after the flick').toBeLessThan(400)
  })

  test('stays open after an upward flick, even from far down', async ({ page }) => {
    const sheet = await openSheet(page)
    const height = (await sheet.boundingBox())?.height ?? 0
    const touch = finger(page)

    await touch.press(await headerPoint(sheet))
    await touch.slide(height * 0.75, 20)
    touch.hold(200)
    // Slow enough that its momentum alone would still carry the sheet past halfway.
    await touch.slide(-10, 6)
    await touch.lift()

    await expect.poll(() => restingGap(page, sheet), 'the sheet settles back to rest').toBeLessThan(1)
    await expect(sheet).toBeVisible()
  })

  test('can be caught on its way out', async ({ page }) => {
    const sheet = await openSheet(page)
    const touch = finger(page)

    await touch.press(await headerPoint(sheet))
    await touch.slide(60, 3)
    await touch.lift()
    await touch.press(await headerPoint(sheet))
    touch.hold(150)
    await touch.lift()

    await expect.poll(() => restingGap(page, sheet), 'the caught sheet settles back').toBeLessThan(1)
    await expect(sheet).toBeVisible()
  })

  test('is pulled down by its body when the body is at the top', async ({ page }) => {
    const sheet = await openSheet(page)
    const start = await top(sheet)
    const touch = finger(page)

    await touch.press(await center(sheet.getByText('Everyone on the shift can read it.')))
    await touch.slide(120, 8)
    expect(await top(sheet), 'the sheet follows the finger').toBeGreaterThan(start + 80)
    await touch.slide(240, 8)
    await touch.lift()
    await expect(sheet).toBeHidden()
  })

  test('keeps a pull on a text field for the field', async ({ page }) => {
    const sheet = await openSheet(page)
    const start = await top(sheet)
    const touch = finger(page)

    await touch.press(await center(sheet.getByRole('textbox', { name: 'Note' })))
    await touch.slide(120, 8)
    expect(await top(sheet), 'the sheet stays where it is').toBeCloseTo(start, 0)
    await touch.lift()
    await expect(sheet).toBeVisible()
  })

  test('scrolls a long body instead of dragging the sheet', async ({ page }) => {
    const sheet = await openSheet(page)
    await sheet.evaluate((dialog) => {
      const body = [...dialog.querySelectorAll('div')].find((element) => getComputedStyle(element).overflowY === 'auto')
      const filler = document.createElement('p')
      filler.textContent = 'More notes.'
      filler.style.height = '2000px'
      body?.append(filler)
      body?.setAttribute('data-testid', 'sheet-body')
    })
    const body = sheet.getByTestId('sheet-body')
    await expect.poll(() => restingGap(page, sheet)).toBeLessThan(1)
    const start = await top(sheet)
    const point = await center(sheet.getByText('Everyone on the shift can read it.'))
    const touch = finger(page)

    await touch.press(point)
    await touch.slide(-200, 10)
    await touch.lift()
    await expect.poll(() => body.evaluate((element) => element.scrollTop), 'an upward drag scrolls the body').toBeGreaterThan(50)
    expect(await top(sheet), 'and leaves the sheet in place').toBeCloseTo(start, 0)
    const scrolled = await body.evaluate((element) => element.scrollTop)

    await touch.press({ x: point.x, y: point.y - 100 })
    await touch.slide(60, 6)
    expect(await top(sheet), 'a pull down mid-scroll does not move the sheet').toBeCloseTo(start, 0)
    await touch.lift()
    expect(await body.evaluate((element) => element.scrollTop), 'it scrolls back up instead').toBeLessThan(scrolled)
  })
})
