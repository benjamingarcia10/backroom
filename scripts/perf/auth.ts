import type { AddressInfo } from 'node:net'
import { createFakeGoogle } from '../fake-google.ts'
import { demo } from '../fixtures/demo.ts'
import { PERF_AUTH_PORT } from '../lib/ports.ts'
import { build, freshState, startPreview } from '../lib/local-server.ts'
import { descendantCpuMs } from '../lib/process-cpu.ts'
import { stopTree } from '../lib/run.ts'
import { cookieOf, finishSignIn, prepareSignIn, SESSION_COOKIE, type PreparedSignIn } from '../lib/sign-in.ts'
import { median, type Measurement, type Probe } from './types.ts'

const PORT = PERF_AUTH_PORT
const STATE_DIR = '.wrangler/perf-auth'
const WARM_UP = 20
const REQUESTS = 300
const BUDGET_MS = 8

interface Batch {
  /** CPU time the Worker runtime used during the batch, divided by the requests in it. */
  cpuPerRequest: number
  /** Each request as the caller saw it, waits included. */
  wall: number[]
}

/**
 * The sign-in callback and one authenticated API request, against the built
 * Worker and the fake Google server.
 *
 * The local runtime does not report CPU time per request, so the probe reads
 * the runtime process's own CPU clock before and after a batch of identical
 * requests and divides. That figure counts everything the runtime did in the
 * batch: this app's code, and also the HTTP parsing and the SQLite work that
 * Cloudflare does not bill to a Worker. It is therefore an upper bound on the
 * billed CPU time, and a mean, which a slow request pulls up further than it
 * would a median. Time spent waiting, on the database file or on the token
 * endpoint, is not CPU time and is left out, which is the point of not
 * timing the requests with a stopwatch.
 */
export const auth: Probe = {
  name: 'auth',
  async run() {
    await build()
    await freshState(STATE_DIR, 'demo')
    const google = createFakeGoogle()
    await new Promise<void>((resolve) => google.listen(0, '127.0.0.1', resolve))
    const googleBase = `http://127.0.0.1:${(google.address() as AddressInfo).port}`
    const server = await startPreview({ port: PORT, stateDir: STATE_DIR, googleBase })
    const app = `http://127.0.0.1:${PORT}`
    const email = demo.people.find((person) => person.role === 'staff' && person.state === 'active')?.email ?? ''

    async function batch(count: number, request: (index: number) => Promise<Response>): Promise<Batch> {
      const wall: number[] = []
      const before = await descendantCpuMs(server.pid ?? 0, 'workerd')
      for (let index = 0; index < count; index++) {
        const started = performance.now()
        const response = await request(index)
        await response.arrayBuffer()
        wall.push(performance.now() - started)
      }
      const after = await descendantCpuMs(server.pid ?? 0, 'workerd')
      return { cpuPerRequest: (after - before) / count, wall }
    }

    try {
      // Every sign-in is started first, so the measured batch holds callbacks and nothing else.
      const prepared: PreparedSignIn[] = []
      for (let index = 0; index < WARM_UP + REQUESTS; index++) prepared.push(await prepareSignIn(app, googleBase, email))

      let session = ''
      const callback = async (index: number) => {
        const response = await finishSignIn(prepared[index] as PreparedSignIn)
        session = cookieOf(response, SESSION_COOKIE)
        return response
      }
      const signedIn = async () => {
        const response = await fetch(`${app}/api/workplace`, { headers: { cookie: session } })
        if (response.status !== 200) throw new Error(`The authenticated request answered ${response.status}`)
        return response
      }

      await batch(WARM_UP, callback)
      const callbacks = await batch(REQUESTS, (index) => callback(WARM_UP + index))
      await batch(WARM_UP, signedIn)
      const requests = await batch(REQUESTS, signedIn)

      const measurement = (label: string, result: Batch): Measurement => ({
        label: `${label}, runtime CPU per request over ${REQUESTS}`,
        value: result.cpuPerRequest,
        unit: 'ms',
        budget: BUDGET_MS,
        detail: `an upper bound on billed CPU time. For scale, the whole request took a median of ${median(result.wall).toFixed(1)} ms with its waits.`,
      })
      return [measurement('sign-in callback', callbacks), measurement('authenticated API request', requests)]
    } finally {
      await stopTree(server)
      await new Promise((resolve) => google.close(resolve))
    }
  },
}
