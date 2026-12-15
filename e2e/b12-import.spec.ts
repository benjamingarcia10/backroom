import path from 'node:path'
import type { Page } from '@playwright/test'
import { addDays } from '../src/shared/time.ts'
import { expect, hasNoHorizontalScroll, resetDatabase, shellReady, sql, test } from './support/test.ts'

const shot = (page: Page, name: string) =>
  process.env.REVIEW_SHOTS ? page.screenshot({ animations: 'disabled', path: path.join('docs', 'review', `b12-${name}.png`), fullPage: true }) : null

/** Far enough back that every week is over in any time zone, and clear of the demo's own weeks. */
const LAST_DAY = addDays(new Date().toISOString().slice(0, 10), -60)
const FIRST_DAY = addDays(LAST_DAY, -374)
const PEOPLE = [
  { name: 'Rowan Vale', id: 'per-demo-owner' },
  { name: 'Imani Brook', id: 'per-demo-manager' },
  { name: 'Teo Marsh', id: 'per-demo-staff-1' },
  { name: 'Priya Lark', id: 'per-demo-staff-2' },
]
const usDate = (iso: string) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}/${iso.slice(0, 4)}`
const csvLine = (cells: string[]) => cells.map((cell) => (/[",\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell)).join(',')

interface YearRow {
  date: string
  person: (typeof PEOPLE)[number]
  starts: number
  ends: number
  readable: boolean
}

/**
 * A year of invented history with headers that are not the standard names:
 * 750 rows, two shifts a day, some names in lower case, and the morning shift
 * of every fiftieth day written as "open-close", which cannot be read.
 */
function yearOfHistory() {
  const rows: Array<YearRow & { cells: string[] }> = []
  for (let day = 0; day < 375; day += 1) {
    const date = addDays(FIRST_DAY, day)
    const store = day % 2 === 0 ? 'Main Street' : 'riverside'
    const morning = PEOPLE[day % 4]
    const afternoon = PEOPLE[(day + 1) % 4]
    if (!morning || !afternoon) throw new Error('no person')
    const readable = day % 50 !== 0
    const spelled = (name: string, index: number) => ((day + index) % 7 === 0 ? name.toLowerCase() : name)
    rows.push({ date, person: morning, starts: 9 * 60, ends: 13 * 60, readable, cells: [usDate(date), spelled(morning.name, 0), readable ? '9-1' : 'open-close', store, ''] })
    rows.push({ date, person: afternoon, starts: 14 * 60, ends: 18 * 60, readable: true, cells: [usDate(date), spelled(afternoon.name, 1), '2-6', store, 'Covering, then till'] })
  }
  const csv = [csvLine(['Day', 'Staff member', 'Shift', 'Store', 'Comments']), ...rows.map((row) => csvLine(row.cells))].join('\n')
  return { rows, csv }
}

async function openImport(page: Page) {
  await page.goto('/settings/import')
  await shellReady(page)
  await expect(page.getByRole('heading', { level: 1, name: 'Import schedule history' })).toBeVisible()
}

async function upload(page: Page, name: string, csv: string) {
  await page.getByLabel('Schedule file').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(csv) })
}

async function mapYearColumns(page: Page) {
  await page.getByRole('combobox', { name: 'Date', exact: true }).selectOption({ label: 'Column 1: Day' })
  await page.getByRole('combobox', { name: 'Person', exact: true }).selectOption({ label: 'Column 2: Staff member' })
  await page.getByRole('combobox', { name: 'Start and end in one column' }).selectOption({ label: 'Column 3: Shift' })
  await page.getByRole('combobox', { name: 'Location', exact: true }).selectOption({ label: 'Column 4: Store' })
  await page.getByRole('combobox', { name: 'Note', exact: true }).selectOption({ label: 'Column 5: Comments' })
}

const count = (page: Page, name: string) => page.getByTestId(`count-${name}`)

const WHO_SEES = 'I know which shifts staff will see straight away, which go into draft weeks, and which are past history.'

async function confirmAndImport(page: Page, button: string) {
  await expect(page.getByRole('button', { name: button })).toHaveCount(0)
  await page.getByRole('checkbox', { name: WHO_SEES }).check()
  await page.getByRole('button', { name: button }).click()
}

test.describe('importing schedule history', () => {
  test.use({ startFrom: 'demo' })
  test.afterAll(() => resetDatabase('demo'))

  test('a year of history with its own headers previews, imports, and imports again as nothing', async ({ page, isMobile }) => {
    test.skip(isMobile, 'laptop lane')
    test.setTimeout(120_000)
    const { rows, csv } = yearOfHistory()
    const readable = rows.filter((row) => row.readable)
    expect(rows).toHaveLength(750)

    await openImport(page)
    await upload(page, 'history.csv', csv)
    await expect(page.getByText('history.csv has 750 rows.')).toBeVisible()
    await page.getByRole('button', { name: 'Check the file' }).click()
    await expect(page.getByRole('combobox', { name: 'Date', exact: true })).toBeVisible()
    await expect(page.getByText('Choose the column with the date.')).toBeVisible()

    await mapYearColumns(page)
    await page.getByRole('button', { name: 'Check the file' }).click()
    await expect(count(page, 'shifts-to-add')).toHaveText(String(readable.length), { timeout: 30_000 })
    await expect(count(page, 'rows-it-cannot-read')).toHaveText(String(rows.length - readable.length))
    await expect(count(page, 'already-in-backroom')).toHaveText('0')
    await expect(page.getByRole('region', { name: 'Rows that will not be imported, with the reason' }).getByRole('rowheader', { name: '2', exact: true })).toBeVisible()
    expect(await hasNoHorizontalScroll(page)).toBe(true)
    await shot(page, 'import-preview')

    await confirmAndImport(page, `Import ${readable.length} shifts`)
    await expect(page.getByRole('heading', { name: 'Import finished' })).toBeVisible({ timeout: 60_000 })
    await expect(count(page, 'shifts-added')).toHaveText(String(readable.length))
    await shot(page, 'import-done')

    // Hours per person for one month equal what the file says.
    const month = addDays(FIRST_DAY, 120).slice(0, 7)
    for (const person of PEOPLE) {
      const expected = readable.filter((row) => row.person.id === person.id && row.date.startsWith(month)).reduce((sum, row) => sum + row.ends - row.starts, 0)
      const [[stored]] = (await sql(
        `SELECT coalesce(sum(shift.ends - shift.starts), 0) FROM shift JOIN schedule_week ON schedule_week.id = shift.week_id
         WHERE schedule_week.state = 'published' AND shift.person_id = '${person.id}' AND shift.date LIKE '${month}-%'`,
      )) as [[number]]
      expect(stored, person.name).toBe(expected)
    }

    await expect(page.getByRole('heading', { name: 'Who sees them changed since the check' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Import another file' }).click()
    await upload(page, 'history.csv', csv)
    await mapYearColumns(page)
    await page.getByRole('button', { name: 'Check the file' }).click()
    await expect(count(page, 'already-in-backroom')).toHaveText(String(readable.length), { timeout: 30_000 })
    await expect(count(page, 'shifts-to-add')).toHaveText('0')
    await shot(page, 'import-twice')
  })

  test('reads 2-7 as two to seven in the afternoon and lists open-close with its row number', async ({ page, isMobile }) => {
    test.skip(isMobile, 'laptop lane')
    const day = addDays(LAST_DAY, -3)
    await openImport(page)
    await upload(page, 'odd.csv', `date,person,start,end\n${day},Teo Marsh,2,7\n${day},Teo Marsh,open,close\n`)
    await page.getByRole('button', { name: 'Check the file' }).click()
    await expect(page.getByText('Choose where these shifts were worked.')).toBeVisible()
    await page.getByRole('combobox', { name: 'Location for every row' }).selectOption({ label: 'Main Street' })
    await page.getByRole('button', { name: 'Check the file' }).click()
    await expect(page.getByText('When a time has no am or pm, a start of 7 to 11 is the morning, 12 is noon and 1 to 6 is the afternoon.')).toBeVisible()
    const problems = page.getByRole('region', { name: 'Rows that will not be imported, with the reason' })
    await expect(problems.getByRole('row').filter({ has: page.getByRole('rowheader', { name: '3', exact: true }) })).toContainText('open')
    await shot(page, 'import-odd-times')
    await confirmAndImport(page, 'Import 1 shift')
    await expect(page.getByRole('heading', { name: 'Import finished' })).toBeVisible()
    expect(await sql(`SELECT starts, ends FROM shift WHERE person_id = 'per-demo-staff-1' AND date = '${day}'`)).toEqual([[14 * 60, 19 * 60]])
  })

  test('maps three spellings of one name to one person', async ({ page, isMobile }) => {
    test.skip(isMobile, 'laptop lane')
    const days = [-10, -9, -8].map((offset) => addDays(LAST_DAY, offset))
    await openImport(page)
    await upload(page, 'names.csv', `date,person,start,end,location\n${days[0]},Teo M,9,5,Main Street\n${days[1]},teo m.,9,5,Main Street\n${days[2]},T. Marsh,9,5,Main Street\n`)
    await page.getByRole('button', { name: 'Check the file' }).click()
    await expect(count(page, 'names-or-places-to-match')).toHaveText('3')
    for (const spelling of ['Teo M', 'teo m.', 'T. Marsh']) await page.getByLabel(`“${spelling}”`).selectOption({ label: 'Teo Marsh' })
    await page.getByRole('button', { name: 'Check again' }).click()
    await expect(count(page, 'shifts-to-add')).toHaveText('3')
    await shot(page, 'import-names')
    await confirmAndImport(page, 'Import 3 shifts')
    await expect(page.getByRole('heading', { name: 'Import finished' })).toBeVisible()
    const stored = await sql(`SELECT count(*) FROM shift WHERE person_id = 'per-demo-staff-1' AND date IN ('${days.join("','")}')`)
    expect(stored).toEqual([[3]])
  })

  test('says which shifts staff see at once, which go into drafts, and which are history', async ({ page, isMobile }) => {
    test.skip(isMobile, 'laptop lane')
    const [[weekStart]] = (await sql('SELECT week_start FROM business')) as [[number]]
    const [[mainStreet]] = (await sql("SELECT id FROM location WHERE name = 'Main Street'")) as [[string]]
    const today = new Date().toISOString().slice(0, 10)
    const startOf = (date: string) => addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() - weekStart + 7) % 7))
    const published = startOf(addDays(today, 200))
    const draft = startOf(addDays(today, 214))
    await sql(`INSERT INTO schedule_week (id, location_id, week_start, state, published_at) VALUES ('${mainStreet}_${published}', '${mainStreet}', '${published}', 'published', '2026-01-01T00:00:00Z')`)
    const past = addDays(LAST_DAY, -30)
    await openImport(page)
    await upload(page, 'mixed.csv', `date,person,start,end,location\n${past},Teo Marsh,9,5,Main Street\n${addDays(draft, 1)},Teo Marsh,9,5,Main Street\n${addDays(published, 1)},Teo Marsh,9,5,Main Street\n${addDays(published, 2)},Priya Lark,9,5,Main Street\n`)
    await page.getByRole('button', { name: 'Check the file' }).click()
    await expect(count(page, 'staff-see-at-once')).toHaveText('2')
    await expect(count(page, 'into-draft-weeks')).toHaveText('1')
    await expect(count(page, 'past-shifts-as-history')).toHaveText('1')
    await expect(page.getByText('2 shifts land today or later in weeks that are already published. Staff see them as soon as the import runs.')).toBeVisible()
    // A manager publishes the draft week while the owner is still on the check step.
    await sql(`INSERT INTO schedule_week (id, location_id, week_start, state, published_at) VALUES ('${mainStreet}_${draft}', '${mainStreet}', '${draft}', 'published', '2026-01-01T00:00:00Z')`)
    await confirmAndImport(page, 'Import 4 shifts')
    await expect(page.getByRole('heading', { name: 'Import finished' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Who sees them changed since the check' })).toBeVisible()
    await expect(count(page, 'staff-saw-at-once')).toHaveText('3')
    await expect(count(page, 'went-into-draft-weeks')).toHaveText('0')
  })

  test('works on a phone without the page scrolling sideways', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'phone lane')
    const day = addDays(LAST_DAY, -20)
    await openImport(page)
    expect(await hasNoHorizontalScroll(page)).toBe(true)
    await upload(page, 'phone.csv', `date,person,start,end,location,note\n${day},Priya Lark,10:15,3:30,Riverside,A long note that would make a table wider than a phone screen\n`)
    await page.getByRole('button', { name: 'Check the file' }).click()
    await expect(count(page, 'shifts-to-add')).toHaveText('1')
    expect(await hasNoHorizontalScroll(page)).toBe(true)
    await shot(page, 'import-phone')
    await confirmAndImport(page, 'Import 1 shift')
    await expect(page.getByRole('heading', { name: 'Import finished' })).toBeVisible()
  })

  test('refuses a file over the row cap with a clear message', async ({ page, isMobile }) => {
    test.skip(isMobile, 'laptop lane')
    await openImport(page)
    const lines = Array.from({ length: 5001 }, () => `${LAST_DAY},Teo Marsh,9,5`)
    await upload(page, 'big.csv', `date,person,start,end\n${lines.join('\n')}`)
    await expect(page.getByText('That file has 5,001 rows. Import up to 5,000 at a time, such as one year per file.')).toBeVisible()
  })
})
