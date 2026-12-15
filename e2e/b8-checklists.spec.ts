import { MAIN_STREET, PEOPLE } from './support/schedule.ts'
import { morningOf, OPENING, runCron, scheduleToday, TODAY, YESTERDAY } from './support/tasks.ts'
import { APP_URL, expect, resetDatabase, shellReady, signInAs, sql, test } from './support/test.ts'

const ORIGINAL = [
  'Turn off the alarm and unlock the front door',
  'Lights and music on',
  'Count the float into the till',
  'Check the answering machine and email',
  'Walk the floor and face the shelves',
  'Turn the sign to Open',
]

test.describe('checklists', () => {
  test.use({ startFrom: 'demo' })
  test.afterAll(() => resetDatabase('demo'))

  test.beforeEach(async () => {
    await sql(`UPDATE checklist_template SET weekdays = CASE location_id WHEN '${MAIN_STREET}' THEN 127 ELSE 0 END`)
  })

  // Lane 2.
  test('an owner builds an eight-step checklist, reorders it by drag and by keyboard, and saves', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await page.goto('/settings')
    await shellReady(page)
    await page.getByRole('button', { name: 'Add checklist' }).click()
    const sheet = page.getByRole('dialog', { name: 'Add a checklist' })
    await sheet.getByLabel('Name').fill('Morning prep')
    const steps = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight']
    for (const step of steps) {
      await sheet.getByLabel('New step').fill(step)
      await sheet.getByLabel('New step').press('Enter')
    }
    const rows = sheet.getByRole('list', { name: 'Steps' }).getByRole('listitem')
    await expect(rows).toHaveCount(8)

    const handle = sheet.getByRole('button', { name: 'Move Eight, position 8 of 8' })
    const from = await handle.boundingBox()
    const to = await rows.first().boundingBox()
    if (!from || !to) throw new Error('The steps did not lay out')
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + from.width / 2, to.y + 4, { steps: 12 })
    await page.mouse.up()
    await expect(sheet.getByRole('button', { name: 'Move Eight, position 1 of 8' })).toBeVisible()

    const two = sheet.getByRole('button', { name: 'Move Two, position 3 of 8' })
    await two.focus()
    await page.keyboard.press('Space')
    await expect(two).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Space')
    await expect(sheet.getByRole('button', { name: 'Move Two, position 4 of 8' })).toBeFocused()
    await page.screenshot({ path: testInfo.outputPath('template.png') })

    await sheet.getByRole('button', { name: 'Add checklist' }).click()
    await expect(sheet).toBeHidden()
    await expect(page.getByRole('list', { name: 'Checklists' })).toContainText('Morning prep')
    expect(
      await sql("SELECT i.label FROM checklist_item i JOIN checklist_template t ON t.id = i.template_id WHERE t.name = 'Morning prep' ORDER BY i.position"),
    ).toEqual(['Eight', 'One', 'Three', 'Two', 'Four', 'Five', 'Six', 'Seven'].map((label) => [label]))

    await page.getByRole('list', { name: 'Checklists' }).getByRole('button', { name: /^Morning prep/ }).click()
    await page.getByRole('dialog', { name: 'Morning prep' }).getByRole('button', { name: 'Remove checklist' }).click()
    const confirm = page.getByRole('dialog', { name: 'Remove Morning prep?' })
    await expect(confirm).toContainText('Days it already ran keep their copy')
    await expect(confirm.getByRole('button', { name: 'Keep checklist' })).toBeFocused()
    await confirm.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(page.getByRole('list', { name: 'Checklists' })).not.toContainText('Morning prep')
  })

  // Lane 5.
  test('running the cron twice for one day makes exactly one run per checklist', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    expect(await sql(`SELECT count(*) FROM checklist_run WHERE date = '${YESTERDAY}'`)).toEqual([[0]])
    await runCron(morningOf(YESTERDAY))
    await runCron(morningOf(YESTERDAY))
    expect(await sql(`SELECT template_id, count(*) FROM checklist_run WHERE date = '${YESTERDAY}' GROUP BY template_id ORDER BY template_id`)).toEqual([
      ['chk-demo-main-closing', 1],
      ['chk-demo-main-opening', 1],
    ])
    expect(await sql(`SELECT count(*) FROM checklist_run_item WHERE run_id = '${OPENING}_${YESTERDAY}'`)).toEqual([[ORIGINAL.length]])

    await page.goto(`/day/${YESTERDAY}`)
    await shellReady(page)
    await expect(page.getByRole('region', { name: /checklist$/ })).toHaveCount(2)
    await page.screenshot({ path: testInfo.outputPath('cron-twice.png'), fullPage: true })
  })

  // Lane 6.
  test('editing a checklist leaves the day it already ran with its original steps', async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, 'laptop lane')
    await runCron(morningOf(YESTERDAY))
    // Signing in opened Today, which made today's run from the template as it was.
    // Wait for that request to land, so it cannot remake the run after it is deleted.
    await expect.poll(async () => Number((await sql(`SELECT count(*) FROM checklist_run WHERE date = '${TODAY}'`))[0]?.[0])).toBeGreaterThan(0)
    await sql(`DELETE FROM checklist_run WHERE date = '${TODAY}'`)
    await page.goto('/settings')
    await shellReady(page)
    await page.getByRole('list', { name: 'Checklists' }).getByRole('button', { name: /^Opening/ }).first().click()
    const sheet = page.getByRole('dialog', { name: 'Opening' })
    await sheet.getByLabel('Name').fill('Opening up')
    await sheet.getByLabel('Step 2', { exact: true }).fill('Music on, quietly')
    await sheet.getByRole('button', { name: 'Remove step 6' }).click()
    await sheet.getByRole('button', { name: 'Save checklist' }).click()
    await expect(sheet).toBeHidden()

    await page.goto(`/day/${YESTERDAY}`)
    await shellReady(page)
    const yesterday = page.getByRole('region', { name: 'Opening checklist' })
    await expect(yesterday.getByRole('checkbox')).toHaveCount(ORIGINAL.length)
    for (const [index, label] of ORIGINAL.entries()) {
      await expect(yesterday.getByTestId('tick-row').nth(index)).toContainText(label)
    }
    await page.screenshot({ path: testInfo.outputPath('template-edit.png'), fullPage: true })

    await page.goto(`/day/${TODAY}`)
    const today = page.getByRole('region', { name: 'Opening up checklist' })
    await expect(today.getByRole('checkbox')).toHaveCount(ORIGINAL.length - 1)
    await expect(today.getByRole('checkbox', { name: 'Music on, quietly' })).toBeVisible()
  })

  // Lane 8.
  test('unticking an item someone else ticked is recorded in the audit trail with the tick', async ({ page, browser }, testInfo) => {
    test.skip(testInfo.project.name === 'phone', 'one browser is enough for the audit trail')
    await scheduleToday('teo')
    await page.goto('/')
    await shellReady(page)
    const step = page.getByRole('checkbox', { name: 'Lights and music on' })
    await step.check()
    await expect(page.getByTestId('tick-row').filter({ has: step })).toContainText('Rowan Vale at')

    const context = await browser.newContext({ baseURL: APP_URL, viewport: { width: 1440, height: 900 } })
    const other = await context.newPage()
    await signInAs(other, 'staff')
    await other.goto('/')
    const theirs = other.getByRole('checkbox', { name: 'Lights and music on' })
    await expect(theirs).toBeChecked()
    await expect(other.getByTestId('tick-row').filter({ has: theirs })).toContainText('Rowan Vale at')
    await theirs.uncheck()
    await expect(theirs).not.toBeChecked()
    await expect.poll(() => sql(`SELECT done_at FROM checklist_run_item WHERE run_id = '${OPENING}_${TODAY}' AND label = 'Lights and music on'`)).toEqual([[null]])
    await other.screenshot({ path: testInfo.outputPath('untick.png') })
    await context.close()

    const trail = await sql("SELECT action, actor_person_id, json_extract(detail, '$.tickedBy') FROM audit_event WHERE entity = 'checklist_run_item' ORDER BY id")
    expect(trail).toEqual([
      ['checklist_item.ticked', PEOPLE.rowan.id, null],
      ['checklist_item.unticked', PEOPLE.teo.id, PEOPLE.rowan.id],
    ])
  })
})
