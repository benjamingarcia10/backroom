import { readFile } from 'node:fs/promises'
import { PEOPLE, WEEK, dayOf, openWeek, seedWeek, shift, type PersonKey, type SeedShift } from './support/schedule.ts'
import { NEXT_PERIOD, PERIOD, minutesIn, openHours, personTotal, showShifts } from './support/hours.ts'
import { expect, hasNoHorizontalScroll, resetDatabase, shellReady, sql, test } from './support/test.ts'
import { decimalHours } from '../src/shared/schedule.ts'

const hour = (h: number, m = 0) => h * 60 + m
const SECOND_WEEK = dayOf(7)

test.describe('the hours report', () => {
  test.use({ startFrom: 'demo', viewer: 'manager' })
  test.afterAll(() => resetDatabase('demo'))

  // Lane 2.
  test('a period of 40 shifts shows every total as the sum of the shifts listed under it', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    const people: PersonKey[] = ['rowan', 'imani', 'teo', 'priya', 'jonah']
    const week = (start: string, prefix: string): SeedShift[] =>
      people.flatMap((person, index) =>
        [0, 1, 2, 3].map((day) => ({
          id: `${prefix}-${person}-${day}`,
          person,
          date: dayOf(day, start),
          starts: hour(8) + index * 15,
          ends: hour(16, 30) - day * 30,
        })),
      )
    await seedWeek(WEEK, 'published', week(WEEK, 'w1'))
    await seedWeek(SECOND_WEEK, 'published', week(SECOND_WEEK, 'w2'))

    await openHours(page)
    await expect(page.getByTestId('period-range')).toHaveText('May 3 – 16, 2032', { useInnerText: true })
    await page.getByRole('button', { name: 'Show all shifts' }).click()
    await expect(page.getByTestId('hours-shift')).toHaveCount(40)

    let grand = 0
    for (const person of people) {
      const group = page.locator('tbody').filter({ has: personTotal(page, person) })
      const rows = await group.getByTestId('hours-shift').evaluateAll((all) => all.map((row) => row.children[1]?.textContent ?? ''))
      expect(rows).toHaveLength(8)
      const sum = rows.reduce((total, text) => total + minutesIn(text), 0)
      expect(minutesIn((await personTotal(page, person).textContent()) ?? ''), `${person}'s total is the sum of their shifts`).toBe(sum)
      const [[stored]] = (await sql(`SELECT sum(ends - starts) FROM shift WHERE person_id = '${PEOPLE[person].id}' AND date BETWEEN '${PERIOD.start}' AND '${PERIOD.end}'`)) as [[number]]
      expect(sum).toBe(stored)
      grand += sum
    }
    expect(minutesIn((await page.getByTestId('hours-grand-total').textContent()) ?? '')).toBe(grand)
    await page.getByRole('button', { name: 'Hide all shifts' }).click()
    await page.screenshot({ path: testInfo.outputPath('hours-laptop.png'), fullPage: true })
  })

  // Lane 4.
  test('a new end time on a past shift changes the total by the edited amount', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'the edit runs in the week grid')
    await seedWeek(WEEK, 'published', [
      { id: 'edit-1', person: 'teo', date: dayOf(0), starts: hour(9), ends: hour(17) },
      { id: 'edit-2', person: 'teo', date: dayOf(2), starts: hour(9), ends: hour(13) },
    ])
    await openHours(page)
    await expect(personTotal(page, 'teo')).toHaveText('12 h')

    await openWeek(page, WEEK, dayOf(0))
    await shift(page, /^Teo Marsh, Monday, May 3/).click()
    const editor = page.getByRole('dialog', { name: 'Edit shift' })
    await editor.getByLabel('Ends').fill('18:30')
    await editor.getByRole('button', { name: 'Save changes' }).click()
    await expect(editor).toBeHidden()
    await expect.poll(() => sql("SELECT ends FROM shift WHERE id = 'edit-1'")).toEqual([[hour(18, 30)]])

    await openHours(page)
    await expect(personTotal(page, 'teo')).toHaveText('13 h 30 min')
    await expect(page.getByTestId('hours-grand-total')).toHaveText('13 h 30 min')
    await page.screenshot({ path: testInfo.outputPath('hours-edit.png') })
  })

  // Lane 5.
  test('the CSV has the totals the page shows', async ({ page }, testInfo) => {
    await seedWeek(WEEK, 'published', [
      { id: 'csv-1', person: 'teo', date: dayOf(0), starts: hour(9), ends: hour(13, 30) },
      { id: 'csv-2', person: 'teo', date: dayOf(1), starts: hour(13, 30), ends: hour(18) },
      { id: 'csv-3', person: 'priya', date: dayOf(2), starts: hour(10), ends: hour(16, 20) },
      { id: 'csv-4', person: 'jonah', date: dayOf(6), starts: hour(22), ends: hour(2) },
    ])
    await openHours(page)
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Export CSV' }).click()
    const file = await download
    expect(file.suggestedFilename()).toBe(`hours-${PERIOD.start}-to-${PERIOD.end}.csv`)
    const bytes = await readFile(await file.path())
    expect([bytes[0], bytes[1], bytes[2]], 'starts with a UTF-8 byte order mark').toEqual([0xef, 0xbb, 0xbf])
    const rows = bytes.toString('utf8').slice(1).trimEnd().split('\r\n').map((line) => line.split(','))
    expect(rows[0]).toEqual(['Person', 'Date', 'Start', 'End', 'Hours', 'Location'])
    expect(rows.filter((row) => row[1] !== 'Total')).toHaveLength(5)
    expect(rows).toContainEqual(['Jonah Reed', dayOf(6), '22:00', '02:00', '4.00', 'Main Street'])

    for (const person of ['teo', 'priya', 'jonah'] as const) {
      const shown = minutesIn((await personTotal(page, person).textContent()) ?? '')
      const totalRow = rows.find((row) => row[0] === PEOPLE[person].name && row[1] === 'Total')
      expect(totalRow?.[4], `${person}'s CSV total matches the page`).toBe(decimalHours(shown))
    }
    expect(rows.find((row) => row[0] === 'Priya Lark' && row[1] === 'Total')?.[4]).toBe('6.33')
    await page.screenshot({ path: testInfo.outputPath('hours-csv.png') })
  })

  // Lane 7.
  test('a period that spans a draft week leaves the draft shifts out and says so', async ({ page }, testInfo) => {
    await seedWeek(WEEK, 'published', [{ id: 'pub-1', person: 'teo', date: dayOf(0), starts: hour(9), ends: hour(17) }])
    await seedWeek(SECOND_WEEK, 'draft', [
      { id: 'draft-1', person: 'teo', date: dayOf(8), starts: hour(9), ends: hour(17) },
      { id: 'draft-2', person: 'priya', date: dayOf(9), starts: hour(9), ends: hour(13) },
    ])
    await openHours(page)
    await expect(personTotal(page, 'teo')).toHaveText('8 h')
    await expect(personTotal(page, 'priya')).toHaveCount(0)
    await expect(page.getByTestId('hours-grand-total')).toHaveText('8 h')
    const note = page.getByTestId('hours-draft-note')
    await expect(note).toContainText('2 shifts in 1 draft week not counted.')
    await expect(note.getByRole('link', { name: 'Main Street, week of May 10 – 16' })).toHaveAttribute(
      'href',
      `/schedule?view=team&week=${SECOND_WEEK}&location=loc-demo-main-street`,
    )
    await page.screenshot({ path: testInfo.outputPath('hours-draft.png') })
  })

  // Lane 8.
  test('a shift that ends after midnight on the last day counts once, in the period it starts in', async ({ page }, testInfo) => {
    await seedWeek(SECOND_WEEK, 'published', [{ id: 'late', person: 'teo', date: PERIOD.end, starts: hour(20), ends: hour(3) }])
    await seedWeek(NEXT_PERIOD.start, 'published', [{ id: 'after', person: 'teo', date: NEXT_PERIOD.start, starts: hour(9), ends: hour(17) }])

    await openHours(page)
    await expect(personTotal(page, 'teo')).toHaveText('7 h')
    await showShifts(page, 'teo')
    await expect(page.getByTestId('hours-shift')).toHaveCount(1)
    await expect(page.getByTestId('hours-shift')).toContainText('8:00 PM – 3:00 AM (next day)')
    await page.screenshot({ path: testInfo.outputPath('hours-boundary.png') })

    await page.getByRole('button', { name: 'Next pay period' }).click()
    await expect(page.getByTestId('period-range')).toContainText(/May 17/)
    await expect(personTotal(page, 'teo')).toHaveText('8 h')
    await expect(page.getByTestId('hours-grand-total')).toHaveText('8 h')
  })

  // Lane 10. Trades do not exist yet, so the shift moves through the editor, which is the call a trade will make.
  test('a shift given to another person takes its hours with it', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'the reassignment runs in the week grid')
    await seedWeek(WEEK, 'published', [
      { id: 'give-1', person: 'teo', date: dayOf(1), starts: hour(9), ends: hour(17) },
      { id: 'keep-1', person: 'teo', date: dayOf(3), starts: hour(9), ends: hour(13) },
    ])
    await openHours(page)
    await expect(personTotal(page, 'teo')).toHaveText('12 h')
    await expect(personTotal(page, 'priya')).toHaveCount(0)

    await openWeek(page, WEEK, dayOf(1))
    await shift(page, /^Teo Marsh, Tuesday, May 4/).click()
    const editor = page.getByRole('dialog', { name: 'Edit shift' })
    await editor.getByLabel('Person').selectOption({ label: PEOPLE.priya.name })
    await editor.getByRole('button', { name: 'Save changes' }).click()
    await expect(editor).toBeHidden()
    await expect.poll(() => sql("SELECT person_id FROM shift WHERE id = 'give-1'")).toEqual([[PEOPLE.priya.id]])

    await openHours(page)
    await expect(personTotal(page, 'teo')).toHaveText('4 h')
    await expect(personTotal(page, 'priya')).toHaveText('8 h')
    await expect(page.getByTestId('hours-grand-total')).toHaveText('12 h')
    await page.screenshot({ path: testInfo.outputPath('hours-trade.png') })
  })

  test('a period with nothing published says so', async ({ page }) => {
    await openHours(page, '2032-07-26')
    await expect(page.getByRole('heading', { name: 'No published hours in this period' })).toBeVisible()
  })

  test.describe('an address the report cannot answer', () => {
    test.use({ allowedConsoleErrors: [/status of 404/] })

    test('a date that is not a real day shows an error, not the current period', async ({ page }) => {
      await page.goto('/hours?period=2032-02-30')
      await shellReady(page)
      await expect(page.getByRole('heading', { name: 'These hours cannot be shown' })).toBeVisible()
      await expect(page.getByText('The address names no real day.')).toBeVisible()
      await expect(page.getByTestId('hours-grand-total')).toHaveCount(0)
      await expect(page.getByTestId('period-range')).toHaveCount(0)
      await page.getByRole('button', { name: 'Show the current period' }).click()
      await expect(page.getByTestId('hours-grand-total')).toBeVisible()
    })

    test('a location that does not exist shows an error, not an empty report', async ({ page }) => {
      await page.goto(`/hours?period=${PERIOD.start}&location=loc-gone`)
      await shellReady(page)
      await expect(page.getByRole('heading', { name: 'These hours cannot be shown' })).toBeVisible()
      await expect(page.getByText('That location does not exist.')).toBeVisible()
      await expect(page.getByTestId('hours-grand-total')).toHaveCount(0)
    })
  })
})

test.describe('my hours', () => {
  test.use({ startFrom: 'demo', viewer: 'staff' })
  test.afterAll(() => resetDatabase('demo'))

  const seed = () =>
    seedWeek(WEEK, 'published', [
      { id: 'mine-1', person: 'teo', date: dayOf(0), starts: hour(9), ends: hour(13, 30) },
      { id: 'mine-2', person: 'teo', date: dayOf(4), starts: hour(13, 30), ends: hour(18) },
      { id: 'theirs-1', person: 'priya', date: dayOf(1), starts: hour(9), ends: hour(17) },
      { id: 'theirs-2', person: 'jonah', date: dayOf(2), starts: hour(9), ends: hour(17) },
    ])

  // Lane 3.
  test("show only the signed-in person's shifts and total", async ({ page, isMobile }, testInfo) => {
    test.skip(!isMobile, 'phone lane')
    await seed()
    await openHours(page)
    await expect(page.getByRole('heading', { name: 'My hours', level: 1 })).toBeVisible()
    await expect(personTotal(page, 'teo')).toHaveText('9 h')
    await expect(page.getByTestId('hours-shift')).toHaveCount(2)
    await expect(page.getByRole('list', { name: 'Your shifts in this pay period' })).toContainText('Monday, May 3')
    for (const other of ['priya', 'jonah', 'rowan', 'imani'] as const) {
      await expect(page.getByText(PEOPLE[other].name)).toHaveCount(0)
    }
    await expect(page.getByRole('button', { name: 'Export CSV' })).toHaveCount(0)
    expect(await hasNoHorizontalScroll(page)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('hours-phone.png') })
  })

  // Lane 9.
  test("are refused for another person's hours through the API", async ({ page }, testInfo) => {
    await seed()
    const theirs = await page.request.get(`/api/hours?date=${WEEK}&person=${PEOPLE.priya.id}`)
    expect(theirs.status()).toBe(403)
    expect(await theirs.json()).toMatchObject({ error: { code: 'forbidden' } })
    expect((await page.request.get(`/api/hours/export?date=${WEEK}`)).status()).toBe(403)

    const own = await page.request.get(`/api/hours?date=${WEEK}&person=${PEOPLE.teo.id}`)
    expect(own.status()).toBe(200)
    expect(((await own.json()) as { people: Array<{ personId: string }> }).people.map((entry) => entry.personId)).toEqual([PEOPLE.teo.id])

    await openHours(page)
    await expect(personTotal(page, 'teo')).toHaveText('9 h')
    await page.screenshot({ path: testInfo.outputPath('hours-forbidden.png') })
  })
})
