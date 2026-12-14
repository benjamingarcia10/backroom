import type { AddressInfo } from 'node:net'
import { chromium } from '@playwright/test'
import { createFakeGoogle } from '../fake-google.ts'
import { demo } from '../fixtures/demo.ts'
import { addDays } from '../../src/shared/time.ts'
import { PERF_WEEK_PORT } from '../lib/ports.ts'
import { build, freshState, startPreview } from '../lib/local-server.ts'
import { descendantCpuMs } from '../lib/process-cpu.ts'
import { stopTree } from '../lib/run.ts'
import { signIn } from '../lib/sign-in.ts'
import { median, type Measurement, type Probe } from './types.ts'

const PORT = PERF_WEEK_PORT
const STATE_DIR = '.wrangler/perf-week'
/** A Monday, which is where the demo business starts its week. */
const WEEK = '2032-05-03'
const SHIFTS = 40
const PEOPLE = 10
const TIME_OFF = 20
/** Each person works the first four days and is away on the fourth and the sixth, so one shift each is on a day off. */
const WORK_DAYS = SHIFTS / PEOPLE
const DAYS_OFF = [3, 5]
const WARM_UP = 20
const BATCHES = 10
const REQUESTS_PER_BATCH = 100
const RENDER_SAMPLES = 10
const CPU_BUDGET_MS = 8
const RENDER_BUDGET_MS = 300

/**
 * A published week of 40 shifts for 10 people, with 20 approved days off, a
 * weekly availability rule per person and 10 shifts in conflict, against the
 * built Worker. The week route reads all of it and checks every shift.
 *
 * The CPU figure is read the way the auth probe reads it: the runtime
 * process's own CPU clock around a batch of identical requests, divided by
 * the batch. It counts the runtime's HTTP and SQLite work as well as this
 * app's code, so it is an upper bound on what Cloudflare would bill. The
 * probe takes ten batches and reports their median. Between them it reads
 * /api/health the same way, because on a busy machine the runtime's own cost
 * per request moves by several milliseconds and that floor says how much of
 * the figure belongs to the week route at all.
 *
 * The render figure runs from the moment the browser has the week's answer
 * to the moment all 40 shifts are in the page, for a signed-in manager at
 * laptop size.
 */
export const week: Probe = {
  name: 'week',
  async run() {
    await build()
    await freshState(STATE_DIR, 'demo')
    const google = createFakeGoogle()
    await new Promise<void>((resolve) => google.listen(0, '127.0.0.1', resolve))
    const googleBase = `http://127.0.0.1:${(google.address() as AddressInfo).port}`
    const server = await startPreview({ port: PORT, stateDir: STATE_DIR, googleBase })
    const app = `http://127.0.0.1:${PORT}`
    const location = demo.locations[0]?.id ?? ''
    const manager = demo.people.find((person) => person.role === 'manager')?.email ?? ''
    const weekUrl = `${app}/api/schedule/week?location=${location}&date=${WEEK}`
    const browser = await chromium.launch()

    try {
      const cookie = await signIn(app, googleBase, manager)
      const send = async (path: string, body: unknown) => {
        const response = await fetch(`${app}${path}`, {
          method: 'POST',
          headers: { cookie, origin: app, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (!response.ok) throw new Error(`${path} answered ${response.status}: ${await response.text()}`)
      }
      const database = async (statement: string) => {
        const response = await fetch(`${app}/cdn-cgi/local/explorer/api/d1/database/DB/raw`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sql: statement }),
        })
        if (!response.ok) throw new Error(`Seeding answered ${response.status}: ${await response.text()}`)
      }
      const extra = Array.from({ length: PEOPLE - demo.people.length }, (_, index) => `per-perf-${index + 1}`)
      const people = [...demo.people.map((person) => person.id), ...extra]
      if (extra.length > 0) {
        await database(
          `INSERT INTO person (id, email, display_name, role, state) VALUES ${extra.map((id) => `('${id}', '${id}@example.com', 'Probe ${id.slice(-1)}', 'staff', 'active')`).join(', ')}`,
        )
      }
      await database(
        `INSERT INTO time_off (id, person_id, first_day, last_day, state) VALUES ${people
          .flatMap((id) => DAYS_OFF.map((day) => `('off-${id}-${day}', '${id}', '${addDays(WEEK, day)}', '${addDays(WEEK, day)}', 'approved')`))
          .join(', ')}`,
      )
      // The seventh day of the week, which starts on a Monday, is a Sunday.
      await database(`INSERT INTO availability_rule (person_id, weekday, kind) VALUES ${people.map((id) => `('${id}', 0, 'unavailable')`).join(', ')}`)
      for (const personId of people) {
        for (let day = 0; day < WORK_DAYS; day++) {
          await send('/api/schedule/shifts', { locationId: location, personId, date: addDays(WEEK, day), starts: 540, ends: 1020, override: true })
        }
      }
      await send('/api/schedule/weeks/publish', { locationId: location, weekStart: WEEK })

      const read = async () => {
        const response = await fetch(weekUrl, { headers: { cookie } })
        const body = (await response.json()) as { shifts?: unknown[]; state?: string; timeOff?: unknown[]; conflicts?: unknown[]; people?: unknown[] }
        const sizes = [body.shifts?.length, body.people?.length, body.timeOff?.length, body.conflicts?.length]
        if (body.state !== 'published' || sizes.join() !== [SHIFTS, PEOPLE, TIME_OFF, PEOPLE].join()) {
          throw new Error(`The week answered ${response.status}, ${body.state}, with shifts, people, time off and conflicts of ${sizes.join(', ')}`)
        }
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
      const cpu: number[] = []
      const floors: number[] = []
      // The two routes take turns, so whatever else the machine is doing falls on both alike.
      for (let batch = 0; batch < BATCHES; batch++) {
        cpu.push(await cpuOf(read))
        floors.push(await cpuOf(floor))
      }

      const [name = '', value = ''] = cookie.split('=')
      const renders: number[] = []
      for (let sample = 0; sample < RENDER_SAMPLES; sample++) {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
        await context.addCookies([{ name, value, url: app }])
        const page = await context.newPage()
        await page.addInitScript((count) => {
          const state = window as unknown as { gridReadyAt?: number }
          const look = () => {
            if (state.gridReadyAt === undefined && document.querySelectorAll('[data-shift-id]').length >= count) {
              state.gridReadyAt = performance.now()
            }
          }
          new MutationObserver(look).observe(document, { childList: true, subtree: true })
        }, SHIFTS)
        await page.goto(`${app}/schedule?view=team&week=${WEEK}`)
        await page.waitForFunction(() => (window as unknown as { gridReadyAt?: number }).gridReadyAt !== undefined)
        renders.push(
          await page.evaluate((date) => {
            const answered = performance
              .getEntriesByType('resource')
              .find((entry) => entry.name.includes('/api/schedule/week') && entry.name.includes(`date=${date}`)) as PerformanceResourceTiming
            return ((window as unknown as { gridReadyAt: number }).gridReadyAt ?? 0) - answered.responseEnd
          }, WEEK),
        )
        await context.close()
      }

      const measurements: Measurement[] = [
        {
          label: `week API with conflict checks for ${SHIFTS} shifts, ${PEOPLE} people and ${TIME_OFF} time-off rows, median runtime CPU per request over ${BATCHES} batches of ${REQUESTS_PER_BATCH}`,
          value: median(cpu),
          unit: 'ms',
          budget: CPU_BUDGET_MS,
          detail: `an upper bound on billed CPU time. Batches: ${cpu.map((ms) => ms.toFixed(1)).join(', ')}. For scale, /api/health, which runs one small query and reads no session, took a median of ${median(floors).toFixed(1)} ms in the same run, so most of this figure is the local runtime's own cost per request.`,
        },
        {
          label: `week grid on screen after the response, median of ${RENDER_SAMPLES}`,
          value: median(renders),
          unit: 'ms',
          budget: RENDER_BUDGET_MS,
          detail: `samples: ${renders.map((ms) => Math.round(ms)).join(', ')}`,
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
