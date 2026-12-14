import type { AddressInfo } from 'node:net'
import { chromium } from '@playwright/test'
import { createFakeGoogle } from '../fake-google.ts'
import { demo } from '../fixtures/demo.ts'
import { PERF_TODAY_PORT } from '../lib/ports.ts'
import { build, freshState, startPreview } from '../lib/local-server.ts'
import { descendantCpuMs } from '../lib/process-cpu.ts'
import { stopTree } from '../lib/run.ts'
import { signIn } from '../lib/sign-in.ts'
import { tenLogFields } from './log.ts'
import { median, type Measurement, type Probe } from './types.ts'

const PORT = PERF_TODAY_PORT
const STATE_DIR = '.wrangler/perf-today'
const WARM_UP = 20
const BATCHES = 10
const REQUESTS_PER_BATCH = 100
const CPU_BUDGET_MS = 8
const TICK_BUDGET_MS = 100

/**
 * Today, against the built Worker and the demo business.
 *
 * The CPU figure reads the runtime process's CPU clock around batches of
 * identical GET /api/tasks/today requests, as the week probe does, so it is
 * an upper bound on what Cloudflare would bill. Each read also runs the
 * statements that make today's checklists when they are missing, which is
 * the route's real cost. /api/health is read between batches the same way,
 * as the floor of what any request costs the local runtime.
 *
 * The tick figure runs from the click on a checklist item to the first
 * animation frame in which its row shows as done, for a signed-in manager at
 * phone size. It is every item of every checklist, ticked one after another,
 * and the run fails on the slowest one.
 */
export const today: Probe = {
  name: 'today',
  async run() {
    await build()
    await freshState(STATE_DIR, 'demo')
    const google = createFakeGoogle()
    await new Promise<void>((resolve) => google.listen(0, '127.0.0.1', resolve))
    const googleBase = `http://127.0.0.1:${(google.address() as AddressInfo).port}`
    const server = await startPreview({ port: PORT, stateDir: STATE_DIR, googleBase })
    const app = `http://127.0.0.1:${PORT}`
    const manager = demo.people.find((person) => person.role === 'manager')?.email ?? ''
    const browser = await chromium.launch()

    try {
      const cookie = await signIn(app, googleBase, manager)
      const read = async () => {
        const response = await fetch(`${app}/api/tasks/today`, { headers: { cookie } })
        const body = (await response.json()) as { locations?: Array<{ runs: unknown[] }> }
        if (!response.ok || !body.locations) throw new Error(`Today answered ${response.status}`)
      }
      const floor = async () => {
        await (await fetch(`${app}/api/health`)).arrayBuffer()
      }
      const cpuOf = async (request: () => Promise<void>) => {
        const before = await descendantCpuMs(server.pid ?? 0, 'workerd')
        for (let index = 0; index < REQUESTS_PER_BATCH; index++) await request()
        return ((await descendantCpuMs(server.pid ?? 0, 'workerd')) - before) / REQUESTS_PER_BATCH
      }
      for (let index = 0; index < WARM_UP; index++) await read()
      const day: { locations: Array<{ runs: unknown[] }> } = await (await fetch(`${app}/api/tasks/today`, { headers: { cookie } })).json()
      const runs = day.locations.flatMap((place) => place.runs)
      if (runs.length === 0) throw new Error('The demo has no checklist today, so there is nothing to tick. It runs Monday to Saturday.')
      const cpu: number[] = []
      const floors: number[] = []
      for (let batch = 0; batch < BATCHES; batch++) {
        cpu.push(await cpuOf(read))
        floors.push(await cpuOf(floor))
      }

      await tenLogFields(app, cookie)
      const readLog = async () => {
        const response = await fetch(`${app}/api/log/today`, { headers: { cookie } })
        const body = (await response.json()) as { fields?: unknown[]; entries?: unknown[] }
        if (!response.ok || body.fields?.length !== 10 || body.entries?.length !== 10) throw new Error(`The log answered ${response.status} without ten filled-in fields`)
      }
      for (let index = 0; index < WARM_UP; index++) await readLog()
      const logCpu: number[] = []
      for (let batch = 0; batch < BATCHES; batch++) logCpu.push(await cpuOf(readLog))

      const [name = '', value = ''] = cookie.split('=')
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 })
      await context.addCookies([{ name, value, url: app }])
      const page = await context.newPage()
      await page.goto(`${app}/`)
      await page.waitForSelector('[data-testid="checklist"] input[type="checkbox"]')
      const ticks = await page.evaluate(async () => {
        const samples: number[] = []
        for (const row of document.querySelectorAll<HTMLElement>('[data-testid="checklist"] [data-testid="tick-row"]:not([data-done])')) {
          const box = row.querySelector<HTMLInputElement>('input[type="checkbox"]')
          if (!box) continue
          const started = performance.now()
          box.click()
          await new Promise<void>((resolve) => {
            const look = () => (row.hasAttribute('data-done') ? resolve() : requestAnimationFrame(look))
            requestAnimationFrame(look)
          })
          samples.push(performance.now() - started)
        }
        return samples
      })
      await context.close()
      if (ticks.length === 0) throw new Error('No checklist item could be ticked')

      const measurements: Measurement[] = [
        {
          label: `Today API, median runtime CPU per request over ${BATCHES} batches of ${REQUESTS_PER_BATCH}`,
          value: median(cpu),
          unit: 'ms',
          budget: CPU_BUDGET_MS,
          detail: `an upper bound on billed CPU time. Batches: ${cpu.map((ms) => ms.toFixed(1)).join(', ')}. For scale, /api/health took a median of ${median(floors).toFixed(1)} ms in the same run (batches: ${floors.map((ms) => ms.toFixed(1)).join(', ')}), so that much of the figure is the local runtime's own cost per request.`,
        },
        {
          label: `Shift log on Today with ten filled-in fields, median runtime CPU per request over ${BATCHES} batches of ${REQUESTS_PER_BATCH}`,
          value: median(logCpu),
          unit: 'ms',
          budget: CPU_BUDGET_MS,
          detail: `GET /api/log/today. Batches: ${logCpu.map((ms) => ms.toFixed(1)).join(', ')}.`,
        },
        {
          label: `tap to visible tick, slowest of ${ticks.length} items`,
          value: Math.max(...ticks),
          unit: 'ms',
          budget: TICK_BUDGET_MS,
          detail: `median ${median(ticks).toFixed(1)} ms. Samples: ${ticks.map((ms) => ms.toFixed(1)).join(', ')}`,
        },
      ]
      return measurements
    } finally {
      await browser.close()
      await stopTree(server)
      await new Promise((resolve) => google.close(resolve))
    }
  },
}
