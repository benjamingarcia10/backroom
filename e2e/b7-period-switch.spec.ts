import { WEEK, dayOf, seedWeek, type SeedShift } from './support/schedule.ts'
import { openHours } from './support/hours.ts'
import { expect, resetDatabase, shellReady, sql, test } from './support/test.ts'

const shiftOn = (date: string): SeedShift => ({ id: `switch-${date}`, person: 'teo', date, starts: 540, ends: 1020 })

/** Lane 6. A change from weekly to twice-monthly pay moves the period boundaries and counts no shift twice. */
test.describe('a new pay period', () => {
  test.use({ startFrom: 'demo' })
  test.afterAll(() => resetDatabase('demo'))

  test('moves the boundaries, and every shift is counted exactly once', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    const dates = [dayOf(0), dayOf(7), dayOf(12), dayOf(13), dayOf(14), dayOf(20)]
    await seedWeek(WEEK, 'published', [shiftOn(dates[0] ?? '')])
    await seedWeek(dayOf(7), 'published', dates.slice(1, 4).map(shiftOn))
    await seedWeek(dayOf(14), 'published', dates.slice(4).map(shiftOn))
    await sql("UPDATE business SET pay_period = 'weekly', pay_period_anchor = '2026-01-05'")

    const counted = async (start: string) => {
      await openHours(page, start)
      const range = await page.getByTestId('period-range').innerText()
      if (await page.getByRole('button', { name: 'Show all shifts' }).isVisible()) {
        await page.getByRole('button', { name: 'Show all shifts' }).click()
      }
      return { range, shifts: await page.getByTestId('hours-shift').count() }
    }

    expect(await counted(WEEK)).toEqual({ range: 'May 3 – 9, 2032', shifts: 1 })

    await page.goto('/settings')
    await shellReady(page)
    await page.getByRole('button', { name: 'Edit pay period' }).click()
    const sheet = page.getByRole('dialog', { name: 'Pay period' })
    await sheet.getByText('Twice a month', { exact: true }).click()
    await sheet.getByRole('button', { name: 'Save changes' }).click()
    await expect(sheet).toBeHidden()
    expect(await sql('SELECT pay_period FROM business')).toEqual([['semimonthly']])

    const first = await counted('2032-05-01')
    const second = await counted('2032-05-16')
    expect(first).toEqual({ range: 'May 1 – 15, 2032', shifts: 3 })
    expect(second).toEqual({ range: 'May 16 – 31, 2032', shifts: 3 })
    expect(first.shifts + second.shifts, 'every shift once').toBe(dates.length)
    await page.screenshot({ path: testInfo.outputPath('period-switch.png') })
  })
})
