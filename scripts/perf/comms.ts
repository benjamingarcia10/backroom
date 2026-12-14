import type { AddressInfo } from 'node:net'
import { chromium } from '@playwright/test'
import { createFakeGoogle } from '../fake-google.ts'
import { demo } from '../fixtures/demo.ts'
import { PERF_COMMS_PORT } from '../lib/ports.ts'
import { build, freshState, startPreview } from '../lib/local-server.ts'
import { descendantCpuMs } from '../lib/process-cpu.ts'
import { stopTree } from '../lib/run.ts'
import { signIn } from '../lib/sign-in.ts'
import { median, type Probe } from './types.ts'

const PORT = PERF_COMMS_PORT
const STATE_DIR = '.wrangler/perf-comms'
const SAMPLES = 10
const WARM_UP = 30
const BATCH = 100
const PAGE_BYTES = 20_000

const API_BUDGET_MS = 8
const RENDER_BUDGET_MS = 200

/** About 20 kB of Markdown with the usual mix: headings, lists, links, emphasis and a table. */
function longPage(): string {
  const sections: string[] = []
  for (let index = 1; sections.join('\n\n').length < PAGE_BYTES; index++) {
    sections.push(
      [
        `## Section ${index}`,
        `Check the **shelves** in area ${index} against the [stock list](https://example.com/list/${index}) and note anything _missing_.`,
        '- Count each item twice\n- Write the total on the sheet\n- Tell the manager on duty about gaps',
        '| Shelf | Items |\n| --- | --- |\n| A | 12 |\n| B | 8 |',
      ].join('\n\n'),
    )
  }
  return sections.join('\n\n')
}

/**
 * Two numbers, against the built Worker and a real browser.
 *
 * The announcements list as staff see it: runtime CPU per request, read the
 * way the auth probe reads it, from the runtime process's own CPU clock
 * around a batch of identical requests. It is an upper bound on billed CPU
 * time. Each of ten batches gives a per-request figure and the run reports
 * the median of the ten.
 *
 * A 20 kB handbook page: the time from tapping it in the contents list until
 * its last heading is painted, timed inside the page. That covers fetching
 * the page, turning its Markdown into elements and laying them out, with the
 * handbook's code already loaded, so it shows the render and not a cold
 * download. Ten samples, each in a fresh browser context, and the run
 * reports the median.
 */
export const comms: Probe = {
  name: 'comms',
  async run() {
    await build()
    await freshState(STATE_DIR, 'demo')
    const google = createFakeGoogle()
    await new Promise<void>((resolve) => google.listen(0, '127.0.0.1', resolve))
    const googleBase = `http://127.0.0.1:${(google.address() as AddressInfo).port}`
    const server = await startPreview({ port: PORT, stateDir: STATE_DIR, googleBase })
    const app = `http://127.0.0.1:${PORT}`
    const email = (role: string) => demo.people.find((person) => person.role === role && person.state === 'active')?.email ?? ''
    const browser = await chromium.launch()

    try {
      const staff = await signIn(app, googleBase, email('staff'))
      const manager = await signIn(app, googleBase, email('manager'))

      const body = longPage()
      const created = await fetch(`${app}/api/handbook`, {
        method: 'POST',
        headers: { cookie: manager, origin: app, 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Stocktake in full', body }),
      })
      if (created.status !== 201) throw new Error(`Creating the long page answered ${created.status}`)
      const pageId = ((await created.json()) as { id: string }).id
      const sectionCount = [...body.matchAll(/^## /gm)].length

      const get = (path: string) => async () => {
        const response = await fetch(`${app}/api${path}`, { headers: { cookie: staff } })
        if (response.status !== 200) throw new Error(`${path} answered ${response.status}`)
        await response.arrayBuffer()
      }
      const list = get('/announcements')
      // The smallest signed-in request, measured beside the list, shows how much of the figure is the runtime's own.
      const baseline = get('/workplace')
      async function batch(request: () => Promise<void>): Promise<{ cpu: number; wall: number }> {
        const before = await descendantCpuMs(server.pid ?? 0, 'workerd')
        const started = performance.now()
        for (let index = 0; index < BATCH; index++) await request()
        const wall = (performance.now() - started) / BATCH
        const after = await descendantCpuMs(server.pid ?? 0, 'workerd')
        return { cpu: (after - before) / BATCH, wall }
      }
      for (let index = 0; index < WARM_UP; index++) await list()
      for (let index = 0; index < WARM_UP; index++) await baseline()
      const perRequest: number[] = []
      const wall: number[] = []
      const base: number[] = []
      for (let sample = 0; sample < SAMPLES; sample++) {
        const measured = await batch(list)
        perRequest.push(measured.cpu)
        wall.push(measured.wall)
        base.push((await batch(baseline)).cpu)
      }

      const [name = '', value = ''] = manager.split('=')
      const renders: number[] = []
      for (let sample = 0; sample < SAMPLES; sample++) {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
        await context.addCookies([{ name, value, url: app }])
        const page = await context.newPage()
        await page.goto(`${app}/handbook`)
        await page.getByRole('link', { name: 'Stocktake in full' }).waitFor()
        // Timed inside the page, so the browser driver's own round trips are not counted.
        const elapsed = await page.evaluate(
          ({ href, lastId }) =>
            new Promise<number>((resolve) => {
              const started = performance.now()
              document.querySelector<HTMLAnchorElement>(`a[href="${href}"]`)?.click()
              const check = () => {
                // One more frame after the heading exists, so the time includes painting it.
                if (document.getElementById(lastId)) requestAnimationFrame(() => resolve(performance.now() - started))
                else requestAnimationFrame(check)
              }
              requestAnimationFrame(check)
            }),
          { href: `/handbook/${pageId}`, lastId: `h-section-${sectionCount}` },
        )
        renders.push(elapsed)
        await context.close()
      }

      return [
        {
          label: `announcements list, runtime CPU per request, median of ${SAMPLES} batches of ${BATCH}`,
          value: median(perRequest),
          unit: 'ms',
          budget: API_BUDGET_MS,
          detail: [
            `an upper bound on billed CPU time. Batches: ${perRequest.map((ms) => ms.toFixed(1)).join(', ')}.`,
            `The smallest signed-in request, /api/workplace, read ${median(base).toFixed(1)} ms the same way.`,
            `Whole list request with its waits: ${median(wall).toFixed(1)} ms.`,
          ].join('\n      '),
        },
        {
          label: `${(body.length / 1000).toFixed(1)} kB handbook page, tap to last heading painted, median of ${SAMPLES}`,
          value: median(renders),
          unit: 'ms',
          budget: RENDER_BUDGET_MS,
          detail: `samples: ${renders.map((ms) => Math.round(ms)).join(', ')}`,
        },
      ]
    } finally {
      await browser.close()
      await stopTree(server)
      await new Promise((resolve) => google.close(resolve))
    }
  },
}
