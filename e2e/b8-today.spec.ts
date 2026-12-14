import { MAIN_STREET, PEOPLE } from './support/schedule.ts'
import { clearToday, scheduleToday, tickedBy, TODAY } from './support/tasks.ts'
import { expect, resetDatabase, shellReady, sql, test } from './support/test.ts'

const OPENING_STEPS = 6

test.describe('Today for staff', () => {
  test.use({ startFrom: 'demo', viewer: 'staff' })
  test.afterAll(() => resetDatabase('demo'))

  test.beforeEach(async () => {
    // Every weekday, so the lanes pass whatever day they run on.
    await sql(`UPDATE checklist_template SET weekdays = CASE location_id WHEN '${MAIN_STREET}' THEN 127 ELSE 0 END`)
  })

  // Lane 3.
  test('ticking the opening checklist is one tap on a large target and shows at once', async ({ page, isMobile }, testInfo) => {
    test.skip(!isMobile, 'phone lane')
    await scheduleToday('teo')
    await page.goto('/')
    await shellReady(page)
    const opening = page.getByRole('region', { name: 'Opening checklist' })
    await expect(opening.getByTestId('tick-row')).toHaveCount(OPENING_STEPS)

    for (const target of await opening.locator('[data-testid="tick-row"] label').all()) {
      const box = await target.boundingBox()
      expect(box?.height, 'each row is a target of at least 44 px').toBeGreaterThanOrEqual(44)
      expect(box?.width).toBeGreaterThanOrEqual(44)
    }

    // The server answers slowly here; the tick must not wait for it.
    await page.route('**/api/tasks/checklist-items/**', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500))
      await route.continue()
    })
    const steps = await opening.getByRole('checkbox').all()
    for (const [index, step] of steps.entries()) {
      await step.click()
      await expect(step, 'the tick shows before the server answers').toBeChecked({ timeout: 250 })
      await expect(opening.getByTestId('checklist-count').or(opening.getByText('All done'))).toHaveText(
        index + 1 === steps.length ? 'All done' : `${index + 1} of ${OPENING_STEPS}`,
        { timeout: 250 },
      )
    }
    await expect(opening.getByText('Teo Marsh at', { exact: false })).toHaveCount(OPENING_STEPS, { timeout: 10_000 })
    await page.screenshot({ path: testInfo.outputPath('today-phone.png'), fullPage: true })
    expect(
      await sql(`SELECT count(*) FROM checklist_run_item WHERE done_by = '${PEOPLE.teo.id}' AND run_id = 'chk-demo-main-opening_${TODAY}'`),
    ).toEqual([[OPENING_STEPS]])
  })

  // Lane 9.
  test('on a day with no shift, Today says so and shows the checklists read-only', async ({ page }, testInfo) => {
    await clearToday('teo')
    await page.goto('/')
    await shellReady(page)
    await expect(page.getByRole('heading', { name: 'No shift today' })).toBeVisible()
    const notice = page.getByTestId('read-only-notice')
    await expect(notice).toContainText('You are not on shift today.')
    await expect(notice).toContainText('Only people on today’s schedule can tick them off.')

    await tickedBy('imani', 'Lights and music on')
    await page.reload()
    const opening = page.getByRole('region', { name: 'Opening checklist' })
    await expect(opening.getByRole('checkbox')).toHaveCount(OPENING_STEPS)
    for (const box of await opening.getByRole('checkbox').all()) await expect(box).toBeDisabled()
    await expect(opening.getByRole('checkbox', { name: 'Lights and music on' })).toBeChecked()
    await expect(opening.getByText('Imani Brook at')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'No tasks today' })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('today-empty.png'), fullPage: true })
  })

  // Lane 10.
  test.describe('without a connection', () => {
    test.use({ allowedConsoleErrors: [/ERR_INTERNET_DISCONNECTED|Failed to fetch|Failed to load resource/] })

    test('a tick saved while offline shows that it failed, and is sent again on reconnect', async ({ page, context }, testInfo) => {
      await scheduleToday('teo')
      await page.goto('/')
      await shellReady(page)
      const step = page.getByRole('checkbox', { name: 'Count the float into the till' })
      await expect(step).toBeEnabled()

      await context.setOffline(true)
      await step.click()
      await expect(step).toBeChecked()
      const row = page.getByTestId('tick-row').filter({ has: step })
      await expect(row.getByRole('status')).toHaveText('Not saved yet. It will be sent again when you are back online.')
      await page.screenshot({ path: testInfo.outputPath('offline-tick.png') })
      expect(await sql(`SELECT done_by FROM checklist_run_item WHERE label = 'Count the float into the till' AND run_id LIKE '%_${TODAY}'`)).toEqual([[null]])

      await context.setOffline(false)
      await expect(row.getByRole('status')).toHaveCount(0)
      await expect(row).toContainText('Teo Marsh at')
      await expect(step).toBeChecked()
      await expect
        .poll(() => sql(`SELECT done_by FROM checklist_run_item WHERE label = 'Count the float into the till' AND run_id LIKE '%_${TODAY}'`))
        .toEqual([[PEOPLE.teo.id]])
    })
  })
})
