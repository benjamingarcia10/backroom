import type { Page } from '@playwright/test'
import { PEOPLE, openTimeOff } from './support/schedule.ts'
import { expect, hasNoHorizontalScroll, overflowingElements, resetDatabase, sql, test } from './support/test.ts'

const toast = (page: Page, text: string | RegExp) => page.getByRole('region', { name: 'Notifications' }).getByText(text).last()
const rules = (personId: string) => sql(`SELECT weekday, kind, starts, ends FROM availability_rule WHERE person_id = '${personId}' ORDER BY weekday`)

test.describe('availability', () => {
  test.use({ startFrom: 'demo', viewer: 'staff' })
  test.afterAll(() => resetDatabase('demo'))

  test('a staff member sets their own week, and it is still there after a reload', async ({ page, isMobile }) => {
    await openTimeOff(page, 'availability')
    const form = page.getByRole('form', { name: 'Your availability' })
    await expect(page.getByLabel('Person'), 'staff edit their own week only').toHaveCount(0)
    await expect(form.getByRole('listitem').first(), 'the week starts on the business week start').toContainText('Monday')
    for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']) {
      await expect(form.getByRole('group', { name: day }).getByRole('radio', { name: 'Available', exact: true })).toBeChecked()
    }

    await form.getByRole('group', { name: 'Sunday' }).getByText('Unavailable').click()
    await form.getByRole('group', { name: 'Friday' }).getByText('Set hours').click()
    await form.getByLabel('Friday, from').fill('17:00')
    await form.getByLabel('Friday, until').fill('01:30')
    await expect(form.getByText('The next morning.')).toBeVisible()
    await expect(form.getByText('You have changes to save.')).toBeVisible()
    if (isMobile) {
      expect(await hasNoHorizontalScroll(page)).toBe(true)
      expect(await overflowingElements(page)).toEqual([])
      for (const label of await form.getByRole('group', { name: 'Friday' }).locator('label').all()) {
        expect((await label.boundingBox())?.height ?? 0, 'each choice is a full touch target').toBeGreaterThanOrEqual(40)
      }
    }
    await form.getByRole('button', { name: 'Save availability' }).click()
    await expect(toast(page, 'Availability saved.')).toBeVisible()
    expect(await rules(PEOPLE.teo.id)).toEqual([
      [0, 'unavailable', null, null],
      [5, 'window', 1020, 90],
    ])

    await page.reload()
    await expect(form.getByRole('group', { name: 'Sunday' }).getByRole('radio', { name: 'Unavailable' })).toBeChecked()
    await expect(form.getByLabel('Friday, from')).toHaveValue('17:00')
    await expect(form.getByLabel('Friday, until')).toHaveValue('01:30')

    await form.getByRole('group', { name: 'Friday' }).getByText('Available', { exact: true }).click()
    await form.getByRole('button', { name: 'Save availability' }).click()
    await expect(toast(page, 'Availability saved.')).toBeVisible()
    expect(await rules(PEOPLE.teo.id)).toEqual([[0, 'unavailable', null, null]])
  })

  test('hours with no length are refused under the field', async ({ page }) => {
    await openTimeOff(page, 'availability')
    const form = page.getByRole('form', { name: 'Your availability' })
    await form.getByRole('group', { name: 'Tuesday' }).getByText('Set hours').click()
    await form.getByLabel('Tuesday, until').fill('09:00')
    await form.getByRole('button', { name: 'Save availability' }).click()
    await expect(form.getByText('End time must differ from start time.')).toBeVisible()
    await expect(form.getByLabel('Tuesday, until')).toBeFocused()
    expect(await rules(PEOPLE.teo.id)).toEqual([])
  })

  test.describe('as a manager', () => {
    test.use({ viewer: 'manager' })

    test('a manager reads and changes anyone\'s week', async ({ page }) => {
      await sql(`INSERT INTO availability_rule (person_id, weekday, kind, starts, ends) VALUES ('${PEOPLE.priya.id}', 3, 'window', 600, 840)`)
      await openTimeOff(page, 'availability')
      await expect(page.getByLabel('Person')).toHaveValue(PEOPLE.imani.id)
      await page.getByLabel('Person').selectOption({ label: PEOPLE.priya.name })
      const form = page.getByRole('form', { name: 'Availability for Priya Lark' })
      await expect(form.getByLabel('Wednesday, from')).toHaveValue('10:00')
      await expect(form.getByLabel('Wednesday, until')).toHaveValue('14:00')
      await form.getByRole('group', { name: 'Saturday' }).getByText('Unavailable').click()
      await form.getByRole('button', { name: 'Save availability' }).click()
      await expect(toast(page, 'Availability saved for Priya Lark.')).toBeVisible()
      expect(await rules(PEOPLE.priya.id)).toEqual([
        [3, 'window', 600, 840],
        [6, 'unavailable', null, null],
      ])
      expect(await rules(PEOPLE.imani.id)).toEqual([])
    })
  })

  test.describe('when the server fails', () => {
    test.use({ allowedConsoleErrors: [/status of 500/] })

    test('the editor shows a skeleton, then a way to try again', async ({ page }) => {
      let fail = true
      await page.route('**/api/availability/*', async (route) => {
        if (!fail) return route.continue()
        await new Promise((resolve) => setTimeout(resolve, 400))
        await route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'Something went wrong. Try again.' } } })
      })
      await openTimeOff(page, 'availability')
      await expect(page.getByTestId('availability-loading')).toBeVisible()
      await expect(page.getByText('Availability could not load')).toBeVisible({ timeout: 15_000 })
      fail = false
      await page.getByRole('button', { name: 'Try again' }).click()
      await expect(page.getByRole('form', { name: 'Your availability' })).toBeVisible()
    })
  })
})
