import { expect, isPhone, shellReady, test } from './support/test.ts'

test.beforeEach(async ({ page }) => {
  await page.goto('/dev/ui')
  await shellReady(page)
})

test('dialog takes focus, closes on Escape and hands focus back', async ({ page }) => {
  const opener = page.getByRole('button', { name: 'Open dialog' })
  await opener.click()

  const dialog = page.getByRole('dialog', { name: 'Remove this shift?' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Keep shift' })).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(opener).toBeFocused()
})

test('dialog closes on a press outside it', async ({ page }) => {
  await page.getByRole('button', { name: 'Open dialog' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await page.mouse.click(5, 5)
  await expect(dialog).toBeHidden()
})

test('page behind an open dialog does not scroll', async ({ page }) => {
  await page.getByRole('button', { name: 'Open dialog' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  const before = await page.evaluate(() => window.scrollY)
  await page.mouse.move(10, 10)
  await page.mouse.wheel(0, 600)
  await page.waitForTimeout(150)
  expect(await page.evaluate(() => window.scrollY)).toBe(before)
})

test('sheet rises from the bottom edge on a phone and is a centred panel on a laptop', async ({ page }, testInfo) => {
  await page.getByRole('button', { name: 'Open sheet' }).first().click()
  const sheet = page.getByRole('dialog', { name: 'Add a note' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByRole('textbox', { name: 'Note' })).toBeFocused()

  await expect
    .poll(async () => {
      const box = await sheet.boundingBox()
      const viewport = page.viewportSize()
      if (!box || !viewport) return 'no box'
      const touchesBottom = Math.abs(box.y + box.height - viewport.height) < 1
      const fullWidth = Math.abs(box.width - viewport.width) < 1
      return touchesBottom && fullWidth ? 'bottom sheet' : 'centred panel'
    })
    .toBe(isPhone(testInfo.project.name) ? 'bottom sheet' : 'centred panel')

  await sheet.getByRole('button', { name: 'Cancel' }).click()
  await expect(sheet).toBeHidden()
})

test('sheet follows a downward drag and closes', async ({ page }, testInfo) => {
  test.skip(!isPhone(testInfo.project.name), 'the drag gesture is for phones')
  await page.getByRole('button', { name: 'Open sheet' }).first().click()
  const sheet = page.getByRole('dialog', { name: 'Add a note' })
  await expect(sheet).toBeVisible()
  await page.waitForTimeout(500)

  const title = await sheet.getByRole('heading', { name: 'Add a note' }).boundingBox()
  if (!title) throw new Error('The sheet has no title box')
  const x = title.x + title.width / 2
  const y = title.y + title.height / 2

  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + 60, { steps: 4 })
  const dragged = await sheet.evaluate((element) => element.getBoundingClientRect().top)
  expect(dragged, 'the sheet tracks the finger').toBeGreaterThan(title.y)
  await page.mouse.move(x, y + 320, { steps: 6 })
  await page.mouse.up()
  await expect(sheet).toBeHidden()
})

test('toast announces itself, offers its action and leaves', async ({ page }) => {
  await page.getByRole('button', { name: 'Show toast with undo' }).click()
  const toasts = page.getByRole('region', { name: 'Notifications' })
  await expect(toasts.getByText('Shift removed.')).toBeVisible()

  await toasts.getByRole('button', { name: 'Undo' }).click()
  await expect(toasts.getByText('Shift removed.')).toBeHidden()
  await expect(toasts.getByText('Shift restored.')).toBeVisible()

  await toasts.getByRole('button', { name: 'Dismiss' }).click()
  await expect(toasts.getByText('Shift restored.')).toBeHidden()
})

test('field ties its label, hint and error to the control', async ({ page }) => {
  const name = page.getByRole('textbox', { name: 'Name' })
  await expect(name).toHaveAccessibleDescription('As it should appear on the schedule.')

  const email = page.getByRole('textbox', { name: 'Email' })
  await expect(email).toHaveAttribute('aria-invalid', 'true')
  await expect(email).toHaveAccessibleDescription('Enter an email address, such as sam@example.com.')

  const size = await name.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))
  const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches)
  if (coarse) expect(size, 'inputs stay at 16px on touch screens so iOS does not zoom').toBeGreaterThanOrEqual(16)
})

test('segmented control moves with the arrow keys', async ({ page }) => {
  const week = page.getByRole('radio', { name: 'Week' })
  await expect(week).toBeChecked()
  await week.focus()
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByRole('radio', { name: 'Day' })).toBeChecked()
})
