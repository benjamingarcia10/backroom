import type { Page } from '@playwright/test'
import { APP_URL, DEMO_ACCOUNTS, expect, resetDatabase, shellReady, signInAsEmail, sql, test } from './support/test.ts'

const contentsList = (page: Page) => page.getByRole('list', { name: 'Pages', exact: true })
const reorderList = (page: Page) => page.getByRole('list', { name: 'Pages, in handbook order' })

async function openContents(page: Page) {
  await page.goto('/handbook')
  await shellReady(page)
  await expect(contentsList(page).getByRole('listitem').first()).toBeVisible()
}

async function openPage(page: Page, title: string) {
  await openContents(page)
  await contentsList(page).getByRole('link', { name: title }).click()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
}

async function editBody(page: Page, title: string, change: (body: string) => string) {
  await openPage(page, title)
  await page.getByRole('button', { name: 'Edit' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Edit page' })).toBeVisible()
  const text = page.getByLabel('Text', { exact: true })
  await text.fill(change(await text.inputValue()))
  const saved = page.waitForResponse((response) => response.url().includes('/api/handbook/') && response.request().method() === 'PUT')
  await page.getByRole('button', { name: 'Save page' }).first().click()
  expect((await saved).status()).toBe(200)
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
}

test.describe('handbook', () => {
  test.use({ startFrom: 'demo' })
  test.afterAll(() => resetDatabase('demo'))

  test('lane 5: a pasted script tag and an onerror image stay inert and show as text', async ({ page }, testInfo) => {
    const ran: string[] = []
    page.on('dialog', (dialog) => {
      ran.push(dialog.message())
      void dialog.dismiss()
    })
    const script = '<script>window.xssRan = "script"; alert("script")</script>'
    const image = '<img src="x" onerror="window.xssRan = \'image\'; alert(\'image\')">'
    await editBody(page, 'Returns policy', (body) => `${body}\n\n${script}\n\n${image}\n\nInline ${image} too.`)

    const article = page.getByRole('article')
    await expect(article).toContainText(script)
    await expect(article).toContainText(image)
    await expect(article.locator('script, img')).toHaveCount(0)
    await page.reload()
    await shellReady(page)
    await expect(article).toContainText(script)
    expect(await page.evaluate(() => (window as { xssRan?: string }).xssRan)).toBeUndefined()
    expect(ran).toEqual([])
    await article.getByText(script).scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('xss.png') })
  })

  test('lane 6: dragging a page to a new place keeps that order after a reload', async ({ page }, testInfo) => {
    await openContents(page)
    await page.getByRole('button', { name: 'Reorder' }).click()
    const rows = reorderList(page).getByRole('listitem')
    await expect(rows).toHaveText([/Opening routine/, /Fitting room routine/, /Returns policy/])

    const handle = page.getByRole('button', { name: 'Drag to reorder Opening routine' })
    const from = await handle.boundingBox()
    const last = await rows.last().boundingBox()
    if (!from || !last) throw new Error('rows are not on screen')
    const saved = page.waitForResponse('**/api/handbook/order')
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + from.width / 2, last.y + last.height * 0.75, { steps: 12 })
    await page.mouse.up()
    expect((await saved).status()).toBe(200)
    await expect(rows).toHaveText([/Fitting room routine/, /Returns policy/, /Opening routine/])
    await page.screenshot({ path: testInfo.outputPath('handbook-order.png') })

    await page.reload()
    await shellReady(page)
    await expect(contentsList(page).getByRole('link')).toHaveText([/Fitting room routine/, /Returns policy/, /Opening routine/])
    expect(await sql('SELECT title FROM handbook_page ORDER BY position')).toEqual([['Fitting room routine'], ['Returns policy'], ['Opening routine']])
  })

  test('reordering works from the keyboard too, and focus stays on the moved page', async ({ page, isMobile }) => {
    test.skip(isMobile, 'a keyboard check')
    await openContents(page)
    await page.getByRole('button', { name: 'Reorder' }).click()
    const up = page.getByRole('button', { name: 'Move Returns policy up' })
    await up.focus()
    const saved = page.waitForResponse('**/api/handbook/order')
    await page.keyboard.press('Enter')
    expect((await saved).status()).toBe(200)
    await expect(reorderList(page).getByRole('listitem')).toHaveText([/Opening routine/, /Returns policy/, /Fitting room routine/])
    await expect(up).toBeFocused()
    await expect(page.getByRole('main').locator('output')).toHaveText('Returns policy moved to position 2 of 3.')

    const saved2 = page.waitForResponse('**/api/handbook/order')
    await page.keyboard.press('Enter')
    await saved2
    await expect(up).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Move Returns policy down' })).toBeFocused()
  })

  test('lane 7: a word found only in a page body brings that page up first', async ({ page }, testInfo) => {
    expect(await sql("SELECT title FROM handbook_page WHERE title LIKE '%cubicle%'")).toEqual([])
    await openContents(page)
    await page.getByRole('searchbox', { name: 'Search the handbook' }).fill('cubicle')
    await expect(page).toHaveURL(/q=cubicle/)
    const results = page.getByRole('list', { name: 'Pages that mention cubicle' })
    await expect(results.getByRole('link').first()).toContainText('Fitting room routine')
    await expect(results.locator('mark').first()).toHaveText('cubicle')
    await page.screenshot({ path: testInfo.outputPath('handbook-search.png') })

    await page.getByRole('searchbox', { name: 'Search the handbook' }).fill('no such word anywhere')
    await expect(page.getByText('No page mentions “no such word anywhere”')).toBeVisible()
  })

  test('lane 8: a manager edits a page while staff have it open, and staff see the new text on their next visit', async ({ page, browser }, testInfo) => {
    const context = await browser.newContext({ baseURL: APP_URL })
    const staff = await context.newPage()
    try {
      await signInAsEmail(staff, DEMO_ACCOUNTS.staff)
      await openPage(staff, 'Opening routine')
      await expect(staff.getByRole('article')).toContainText('Allow 30 minutes')

      await editBody(page, 'Opening routine', (body) => body.replace('Allow 30 minutes', 'Allow 45 minutes'))
      await expect(page.getByRole('article')).toContainText('Allow 45 minutes')

      await staff.getByRole('link', { name: 'Handbook', exact: true }).filter({ visible: true }).first().click()
      await contentsList(staff).getByRole('link', { name: 'Opening routine' }).click()
      await expect(staff.getByRole('article')).toContainText('Allow 45 minutes')
      await expect(staff.getByRole('button', { name: 'Edit' })).toHaveCount(0)
      await staff.screenshot({ path: testInfo.outputPath('handbook-live.png') })
    } finally {
      await context.close()
    }
  })

  test('lane 10: a long page on a phone has a tappable contents list and text of 16 px or more', async ({ page, isMobile }, testInfo) => {
    test.skip(!isMobile, 'a phone lane')
    const sections = Array.from({ length: 10 }, (_, index) => {
      const paragraph = `Step ${index + 1} of the stockroom count. Check each shelf against the list, note anything missing and tell the manager on duty before the end of the shift.`
      return `## Stockroom section ${index + 1}\n\n${paragraph}\n\n${paragraph}\n\n- Shelf A\n- Shelf B`
    })
    await sql(
      `INSERT INTO handbook_page (id, title, body, position) VALUES ('hb-long', 'Stocktake guide', '${sections.join('\n\n').replaceAll("'", "''")}', 9)`,
    )
    await page.goto('/handbook/hb-long')
    await shellReady(page)
    await expect(page.getByRole('heading', { level: 1, name: 'Stocktake guide' })).toBeVisible()

    await page.getByText('On this page').filter({ visible: true }).tap()
    const contents = page.getByRole('navigation', { name: 'On this page' })
    await contents.getByRole('link', { name: 'Stockroom section 8' }).tap()
    const target = page.getByRole('heading', { level: 2, name: 'Stockroom section 8' })
    await expect(target).toBeInViewport()
    await expect(page).toHaveURL(/#h-stockroom-section-8$/)
    const top = (await target.boundingBox())?.y ?? 0
    const bar = (await page.locator('header').first().boundingBox())?.height ?? 0
    expect(top, 'the heading is not hidden under the top bar').toBeGreaterThanOrEqual(bar)

    const sizes = await page.evaluate(() =>
      [...document.querySelectorAll('article p, article li, nav[aria-label="On this page"] a')].map((element) =>
        Number.parseFloat(getComputedStyle(element).fontSize),
      ),
    )
    expect(sizes.length).toBeGreaterThan(20)
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16)
    for (const link of await contents.getByRole('link').all()) {
      expect((await link.boundingBox())?.height ?? 0, 'each contents link is a full touch target').toBeGreaterThanOrEqual(44)
    }
    await page.screenshot({ path: testInfo.outputPath('handbook-phone.png') })
  })

  test('a link to a heading in the text stays on the page and brings the heading into view', async ({ page }) => {
    const filler = Array.from({ length: 30 }, (_, index) => `Paragraph ${index + 1} of the routine, long enough to push the next heading well off screen.`)
    const body = ['[Jump to closing](#h-closing-up)', ...filler, '## Closing up', 'Lock the back door last.'].join('\n\n')
    await sql(`INSERT INTO handbook_page (id, title, body, position) VALUES ('hb-jump', 'Evening routine', '${body.replaceAll("'", "''")}', 9)`)
    await page.goto('/handbook/hb-jump')
    await shellReady(page)
    const heading = page.getByRole('heading', { level: 2, name: 'Closing up' })
    await expect(heading).not.toBeInViewport()
    // A full reload would lose this mark.
    await page.evaluate(() => Object.assign(window, { stayedOnPage: true }))

    await page.getByRole('article').getByRole('link', { name: 'Jump to closing' }).click()
    await expect(heading).toBeInViewport()
    await expect(page).toHaveURL(/\/handbook\/hb-jump#h-closing-up$/)
    expect(await page.evaluate(() => (window as { stayedOnPage?: boolean }).stayedOnPage)).toBe(true)
    await expect(page.getByRole('heading', { level: 1, name: 'Evening routine' })).toBeAttached()
  })

  test.describe('when two managers edit one page', () => {
    test.use({ allowedConsoleErrors: [/409/] })

    test('a save over a newer one is refused even after the editor refetched, and the typed text stays', async ({ page, browser }) => {
      await openPage(page, 'Returns policy')
      await page.getByRole('button', { name: 'Edit' }).click()
      const text = page.getByLabel('Text', { exact: true })
      await text.fill('Version from the first manager.')

      const context = await browser.newContext({ baseURL: APP_URL })
      try {
        const other = await context.newPage()
        await signInAsEmail(other, DEMO_ACCOUNTS.manager)
        const current = (await (await other.request.get('/api/handbook/hb-demo-returns')).json()) as { revision: number }
        const saved = await other.request.put('/api/handbook/hb-demo-returns', {
          headers: { origin: APP_URL },
          data: { title: 'Returns policy', body: 'Version from the second manager.', expectedRevision: current.revision },
        })
        expect(saved.status()).toBe(200)
      } finally {
        await context.close()
      }

      // The first manager's window loses focus and gets it back, which makes the page query refetch.
      const refetched = page.waitForResponse((response) => response.url().endsWith('/api/handbook/hb-demo-returns') && response.request().method() === 'GET')
      await page.evaluate(() => {
        const set = (state: string) => Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
        // TanStack Query listens on window, so the event bubbles up from the document.
        set('hidden')
        document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
        set('visible')
        document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
      })
      await refetched

      const refused = page.waitForResponse((response) => response.request().method() === 'PUT')
      await page.getByRole('button', { name: 'Save page' }).first().click()
      expect((await refused).status()).toBe(409)
      const conflict = page.getByRole('alert').filter({ hasText: 'saved this page while you were editing' })
      await expect(conflict).toBeVisible()
      await expect(text).toHaveValue('Version from the first manager.')
      expect(await sql("SELECT body FROM handbook_page WHERE id = 'hb-demo-returns'")).toEqual([['Version from the second manager.']])

      await conflict.getByRole('button', { name: 'Save mine over theirs' }).click()
      await expect(page.getByRole('heading', { level: 1, name: 'Returns policy' })).toBeVisible()
      await expect(page.getByRole('article')).toContainText('Version from the first manager.')
      expect(await sql("SELECT body FROM handbook_page WHERE id = 'hb-demo-returns'")).toEqual([['Version from the first manager.']])
    })

    test('the refused editor can load the other version instead', async ({ page }) => {
      await openPage(page, 'Fitting room routine')
      await page.getByRole('button', { name: 'Edit' }).click()
      await page.getByLabel('Text', { exact: true }).fill('Mine.')
      await sql("UPDATE handbook_page SET body = 'Theirs.', revision = revision + 1 WHERE id = 'hb-demo-fitting-rooms'")
      await page.getByRole('button', { name: 'Save page' }).first().click()
      const conflict = page.getByRole('alert').filter({ hasText: 'saved this page while you were editing' })
      await conflict.getByRole('button', { name: 'Discard mine, load theirs' }).click()
      await expect(page.getByLabel('Text', { exact: true })).toHaveValue('Theirs.')
      await expect(conflict).toBeHidden()
      // Their version is now the starting point, so leaving asks nothing.
      await page.getByRole('link', { name: 'Fitting room routine' }).click()
      await expect(page.getByRole('heading', { level: 1, name: 'Fitting room routine' })).toBeVisible()
    })
  })

  test('a manager adds a page, and leaving with unsaved text asks first', async ({ page }) => {
    await openContents(page)
    await page.getByRole('button', { name: 'New page' }).click()
    await page.getByLabel('Title').fill('Lost property')
    await page.getByLabel('Text', { exact: true }).fill('Keep found items in the **blue box** for 30 days.')
    await page.getByRole('link', { name: 'Handbook', exact: true }).filter({ visible: true }).first().click()
    const leave = page.getByRole('dialog', { name: 'Leave without saving?' })
    await expect(leave).toBeVisible()
    await leave.getByRole('button', { name: 'Keep editing' }).click()
    await expect(page.getByLabel('Title')).toHaveValue('Lost property')

    await page.getByRole('button', { name: 'Add page' }).first().click()
    await expect(page.getByRole('heading', { level: 1, name: 'Lost property' })).toBeVisible()
    await expect(page.getByRole('article').locator('strong')).toHaveText('blue box')
    await openContents(page)
    await expect(contentsList(page).getByRole('link').last()).toContainText('Lost property')
  })

  test.describe('as staff', () => {
    test.use({ viewer: 'staff' })

    test('staff read pages but have no way to change them', async ({ page }) => {
      await openContents(page)
      await expect(page.getByRole('button', { name: 'New page' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Reorder' })).toHaveCount(0)
      await page.goto('/handbook/hb-demo-opening/edit')
      await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible()
    })
  })
})
