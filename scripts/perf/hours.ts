import type { AddressInfo } from 'node:net'
import { createFakeGoogle } from '../fake-google.ts'
import { demo } from '../fixtures/demo.ts'
import { addDays } from '../../src/shared/time.ts'
import { PERF_HOURS_PORT } from '../lib/ports.ts'
import { build, freshState, startPreview } from '../lib/local-server.ts'
import { descendantCpuMs } from '../lib/process-cpu.ts'
import { stopTree } from '../lib/run.ts'
import { signIn } from '../lib/sign-in.ts'
import { median, type Measurement, type Probe } from './types.ts'

const PORT = PERF_HOURS_PORT
const STATE_DIR = '.wrangler/perf-hours'
/** A Monday that starts one of the demo's two-week pay periods. */
const PERIOD_START = '2032-05-03'
const SHIFTS = 200
/** Three shifts a day that never overlap, so one person can hold all three. */
const SLOTS = [
  [480, 720],
  [780, 1020],
  [1080, 1320],
] as const
const WARM_UP = 20
const BATCHES = 10
const REQUESTS_PER_BATCH = 100
const CPU_BUDGET_MS = 8

/**
 * The hours report for a two-week period of 200 published shifts at two
 * locations, read as a manager for everyone, against the built Worker. The
 * CPU figure is read the way the week probe reads it: the runtime's own CPU
 * clock around a batch of identical requests, with /api/health measured
 * between batches as the floor the local runtime costs per request.
 */
export const hours: Probe = {
  name: 'hours',
  async run() {
    await build()
    await freshState(STATE_DIR, 'demo')
    const google = createFakeGoogle()
    await new Promise<void>((resolve) => google.listen(0, '127.0.0.1', resolve))
    const googleBase = `http://127.0.0.1:${(google.address() as AddressInfo).port}`
    const server = await startPreview({ port: PORT, stateDir: STATE_DIR, googleBase })
    const app = `http://127.0.0.1:${PORT}`
    const manager = demo.people.find((person) => person.role === 'manager')?.email ?? ''
    const people = demo.people.filter((person) => person.state === 'active')
    const locations = demo.locations.map((location) => location.id)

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
      const shifts = Array.from({ length: 14 }, (_, day) => addDays(PERIOD_START, day)).flatMap((date) =>
        SLOTS.flatMap(([starts, ends], slot) =>
          people.map((person) => ({ locationId: locations[slot % locations.length], personId: person.id, date, starts, ends })),
        ),
      )
      for (const shift of shifts.slice(0, SHIFTS)) await send('/api/schedule/shifts', shift)
      for (const locationId of locations) {
        for (const weekStart of [PERIOD_START, addDays(PERIOD_START, 7)]) await send('/api/schedule/weeks/publish', { locationId, weekStart })
      }

      const read = async () => {
        const response = await fetch(`${app}/api/hours?date=${PERIOD_START}`, { headers: { cookie } })
        const body = (await response.json()) as { people?: Array<{ shifts: unknown[] }> }
        const counted = body.people?.reduce((sum, entry) => sum + entry.shifts.length, 0)
        if (counted !== SHIFTS) throw new Error(`The hours report answered ${response.status} with ${counted} shifts`)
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
      for (let batch = 0; batch < BATCHES; batch++) {
        cpu.push(await cpuOf(read))
        floors.push(await cpuOf(floor))
      }

      const measurements: Measurement[] = [
        {
          label: `hours API with ${SHIFTS} shifts, median runtime CPU per request over ${BATCHES} batches of ${REQUESTS_PER_BATCH}`,
          value: median(cpu),
          unit: 'ms',
          budget: CPU_BUDGET_MS,
          detail: `an upper bound on billed CPU time. Batches: ${cpu.map((ms) => ms.toFixed(1)).join(', ')}. For scale, /api/health took a median of ${median(floors).toFixed(1)} ms in the same run (batches: ${floors.map((ms) => ms.toFixed(1)).join(', ')}), so that much of the figure is the local runtime's own cost per request.`,
        },
      ]
      return measurements
    } finally {
      await stopTree(server)
      await new Promise((resolve) => google.close(resolve))
    }
  },
}
