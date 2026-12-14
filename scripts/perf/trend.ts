import type { AddressInfo } from 'node:net'
import { createFakeGoogle } from '../fake-google.ts'
import { demo } from '../fixtures/demo.ts'
import { TREND_DAYS } from '../../src/shared/log.ts'
import { addDays, todayIn } from '../../src/shared/time.ts'
import { PERF_TREND_PORT } from '../lib/ports.ts'
import { build, freshState, startPreview } from '../lib/local-server.ts'
import { descendantCpuMs } from '../lib/process-cpu.ts'
import { stopTree } from '../lib/run.ts'
import { signIn } from '../lib/sign-in.ts'
import { median, type Measurement, type Probe } from './types.ts'

const STATE_DIR = '.wrangler/perf-trend'
const WARM_UP = 20
const BATCHES = 10
const REQUESTS_PER_BATCH = 100
const CPU_BUDGET_MS = 8

/**
 * A number field's 30-day trend, against the built Worker and the demo
 * business, whose first log field has four weeks of entries. CPU is read
 * from the runtime process around batches of identical requests, as the
 * today probe does, so it is an upper bound on billed CPU time.
 */
export const trend: Probe = {
  name: 'trend',
  async run() {
    await build()
    await freshState(STATE_DIR, 'demo')
    const google = createFakeGoogle()
    await new Promise<void>((resolve) => google.listen(0, '127.0.0.1', resolve))
    const googleBase = `http://127.0.0.1:${(google.address() as AddressInfo).port}`
    const server = await startPreview({ port: PERF_TREND_PORT, stateDir: STATE_DIR, googleBase })
    const app = `http://127.0.0.1:${PERF_TREND_PORT}`
    const manager = demo.people.find((person) => person.role === 'manager')?.email ?? ''
    const field = demo.logFields?.find((candidate) => candidate.kind === 'number')?.id ?? ''
    const to = todayIn(demo.business.timeZone)
    const url = `${app}/api/log/trend?fieldId=${field}&from=${addDays(to, -(TREND_DAYS - 1))}&to=${to}`

    try {
      const cookie = await signIn(app, googleBase, manager)
      const read = async () => {
        const response = await fetch(url, { headers: { cookie } })
        const body = (await response.json()) as { points?: unknown[] }
        if (!response.ok || !body.points || body.points.length < 20) throw new Error(`The trend answered ${response.status} without four weeks of points`)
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
          label: `${TREND_DAYS}-day trend API, median runtime CPU per request over ${BATCHES} batches of ${REQUESTS_PER_BATCH}`,
          value: median(cpu),
          unit: 'ms',
          budget: CPU_BUDGET_MS,
          detail: `Batches: ${cpu.map((ms) => ms.toFixed(1)).join(', ')}. /api/health took a median of ${median(floors).toFixed(1)} ms in the same run (batches: ${floors.map((ms) => ms.toFixed(1)).join(', ')}).`,
        },
      ]
      return measurements
    } finally {
      await stopTree(server)
      await new Promise((resolve) => google.close(resolve))
    }
  },
}
