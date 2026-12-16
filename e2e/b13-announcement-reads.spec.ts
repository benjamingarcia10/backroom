import type { Page } from '@playwright/test'
import { PEOPLE } from './support/schedule.ts'
import { expect, resetDatabase, shellReady, sql, test } from './support/test.ts'

const POST = 'post-e2e-reads'
const TITLE = 'Reads line up'

const thePost = (page: Page) => page.getByTestId('announcement').filter({ has: page.getByRole('heading', { name: TITLE }) })

test.describe('read counts on announcements', () => {
  test.use({ startFrom: 'demo' })
  test.afterAll(() => resetDatabase('demo'))

  test.beforeEach(async () => {
    await sql(`INSERT INTO announcement (id, title, body, author_person_id) VALUES ('${POST}', '${TITLE}', 'Body.', 'per-demo-owner')`)
    await sql(`INSERT INTO announcement_ack (announcement_id, person_id) VALUES ('${POST}', 'per-demo-owner')`)
  })

  test('the count beside a post agrees with the readers list after someone else reads it', async ({ page }) => {
    await page.goto('/announcements')
    await shellReady(page)
    const readers = thePost(page).getByRole('button', { name: /^Read by/ })
    const before = await readers.textContent()
    const [, read, of] = /Read by (\d+) of (\d+)/.exec(before ?? '') ?? []

    await sql(`INSERT INTO announcement_ack (announcement_id, person_id) VALUES ('${POST}', '${PEOPLE.teo.id}')`)
    await readers.click()
    const sheet = page.getByRole('dialog', { name: 'Who has read it' })
    await expect(sheet.getByRole('list', { name: 'Read', exact: true })).toContainText(PEOPLE.teo.name)
    const listed = await sheet.getByRole('list', { name: 'Read', exact: true }).getByRole('listitem').count()
    await sheet.getByRole('button', { name: 'Done' }).click()
    await expect(sheet).toBeHidden()

    expect(listed).toBe(Number(read) + 1)
    await expect(readers).toHaveText(`Read by ${listed} of ${of}`)
  })
})
