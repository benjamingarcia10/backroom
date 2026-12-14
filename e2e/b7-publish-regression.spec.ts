import { PEOPLE, WEEK, dayOf, openWeek, seedWeek, total, type PersonKey } from './support/schedule.ts'
import { openHours, personTotal } from './support/hours.ts'
import { expect, resetDatabase, test } from './support/test.ts'

const hour = (h: number, m = 0) => h * 60 + m

/**
 * Lane 1. The publish scenario of the schedule phase still gives the same
 * weekly totals in the grid, and the hours report agrees with every one.
 */
test.describe('publishing a week', () => {
  test.use({ startFrom: 'demo', viewer: 'manager' })
  test.afterAll(() => resetDatabase('demo'))

  test('keeps the grid totals, and the hours report shows the same totals', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'the week grid is the laptop layout')
    const people: PersonKey[] = ['teo', 'priya', 'jonah', 'imani']
    await seedWeek(
      WEEK,
      'draft',
      people.flatMap((person, index) =>
        [0, 1, 2, 3, 4, 5, 6].map((day) => ({
          id: `reg-${person}-${day}`,
          person,
          date: dayOf(day),
          starts: hour(9) + index * 30,
          ends: day === 6 ? hour(1) : hour(17, 30) - index * 15,
        })),
      ),
    )
    await openWeek(page)
    const before = new Map<string, string>()
    for (const person of people) before.set(person, (await total(page, PEOPLE[person].id).textContent()) ?? '')
    const week = (await total(page, 'week').textContent()) ?? ''

    await page.getByRole('button', { name: 'Publish' }).click()
    await page.getByRole('dialog', { name: 'Publish this week?' }).getByRole('button', { name: 'Publish' }).click()
    await expect(page.getByTestId('week-state')).toHaveText('Published')
    for (const person of people) await expect(total(page, PEOPLE[person].id)).toHaveText(before.get(person) ?? '')
    await expect(total(page, 'week')).toHaveText(week)
    await page.screenshot({ path: testInfo.outputPath('publish-regression.png') })

    await openHours(page)
    for (const person of people) await expect(personTotal(page, person), `${person} matches the grid`).toHaveText(before.get(person) ?? '')
    await expect(page.getByTestId('hours-grand-total')).toHaveText(week)
  })
})
