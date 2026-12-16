import type { AddressInfo } from 'node:net'
import { createFakeGoogle } from '../fake-google.ts'
import { demo } from '../fixtures/demo.ts'
import { PERF_PULSE_PORT } from '../lib/ports.ts'
import { build, freshState, startPreview } from '../lib/local-server.ts'
import { descendantCpuMs } from '../lib/process-cpu.ts'
import { stopTree } from '../lib/run.ts'
import { signIn } from '../lib/sign-in.ts'
import { median, type Probe } from './types.ts'

const PORT = PERF_PULSE_PORT
const STATE_DIR = '.wrangler/perf-pulse'
const SAMPLES = 10
const WARM_UP = 30
const BATCH = 100

const CPU_BUDGET_MS = 8

/**
 * The pulse every open page polls, as the owner asks for it, since the owner
 * gets every count: unread posts, the reads mark, time off, trades and
 * calendar sync. Runtime CPU per request, read from the runtime process's own
 * CPU clock around batches of identical requests, the way the comms probe
 * reads it. It is an upper bound on billed CPU time. The smallest signed-in
 * request, /api/workplace, is measured beside it to show the runtime's share.
 */
export const pulse: Probe = {
  name: 'pulse',
  async run() {
    await build()
    await freshState(STATE_DIR, 'demo')
    const google = createFakeGoogle()
    await new Promise<void>((resolve) => google.listen(0, '127.0.0.1', resolve))
    const googleBase = `http://127.0.0.1:${(google.address() as AddressInfo).port}`
    const server = await startPreview({ port: PORT, stateDir: STATE_DIR, googleBase })
    const app = `http://127.0.0.1:${PORT}`

    try {
      const owner = await signIn(app, googleBase, demo.people.find((person) => person.role === 'owner')?.email ?? '')
      const get = (path: string) => async () => {
        const response = await fetch(`${app}/api${path}`, { headers: { cookie: owner } })
        if (response.status !== 200) throw new Error(`${path} answered ${response.status}`)
        await response.arrayBuffer()
      }
      const asked = get('/pulse')
      const baseline = get('/workplace')
      async function batch(request: () => Promise<void>): Promise<{ cpu: number; wall: number }> {
        const before = await descendantCpuMs(server.pid ?? 0, 'workerd')
        const started = performance.now()
        for (let index = 0; index < BATCH; index++) await request()
        const wall = (performance.now() - started) / BATCH
        const after = await descendantCpuMs(server.pid ?? 0, 'workerd')
        return { cpu: (after - before) / BATCH, wall }
      }
      for (let index = 0; index < WARM_UP; index++) await asked()
      for (let index = 0; index < WARM_UP; index++) await baseline()
      const cpu: number[] = []
      const wall: number[] = []
      const base: number[] = []
      for (let sample = 0; sample < SAMPLES; sample++) {
        const measured = await batch(asked)
        cpu.push(measured.cpu)
        wall.push(measured.wall)
        base.push((await batch(baseline)).cpu)
      }
      return [
        {
          label: `pulse as the owner, runtime CPU per request, median of ${SAMPLES} batches of ${BATCH}`,
          value: median(cpu),
          unit: 'ms',
          budget: CPU_BUDGET_MS,
          detail: [
            `an upper bound on billed CPU time. Batches: ${cpu.map((ms) => ms.toFixed(1)).join(', ')}.`,
            `The smallest signed-in request, /api/workplace, read ${median(base).toFixed(1)} ms the same way.`,
            `Whole pulse request with its waits: ${median(wall).toFixed(1)} ms.`,
          ].join('\n      '),
        },
      ]
    } finally {
      await stopTree(server)
      await new Promise((resolve) => google.close(resolve))
    }
  },
}
