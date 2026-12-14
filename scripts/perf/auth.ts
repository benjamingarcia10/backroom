import type { AddressInfo } from 'node:net'
import { createFakeGoogle } from '../fake-google.ts'
import { demo } from '../fixtures/demo.ts'
import { build, freshState, startPreview } from '../lib/local-server.ts'
import { stopTree } from '../lib/run.ts'
import { cookieOf, finishSignIn, prepareSignIn, SESSION_COOKIE } from '../lib/sign-in.ts'
import { median, type Probe } from './types.ts'

const PORT = 4328
const STATE_DIR = '.wrangler/perf-auth'
const WARM_UP = 5
const SAMPLES = 30
const BUDGET_MS = 8

async function timed(request: () => Promise<Response>): Promise<{ ms: number; response: Response }> {
  const started = performance.now()
  const response = await request()
  await response.arrayBuffer()
  return { ms: performance.now() - started, response }
}

/**
 * The sign-in callback and one authenticated API request, against the built
 * Worker and the fake Google server.
 *
 * The local runtime does not report CPU time, so each number is the whole
 * request as the caller sees it over loopback: the Worker's CPU time plus its
 * waits on the database, and for the callback its call to the token endpoint.
 * That makes each number an upper bound on CPU time. A value under the budget
 * proves the CPU time is under it. A value over the budget would not prove
 * the opposite, and would call for a closer look.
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

    const callbacks: number[] = []
    const requests: number[] = []
    try {
      for (let sample = 0; sample < WARM_UP + SAMPLES; sample++) {
        const prepared = await prepareSignIn(app, googleBase, email)
        const callback = await timed(() => finishSignIn(prepared))
        const session = cookieOf(callback.response, SESSION_COOKIE)
        const request = await timed(() => fetch(`${app}/api/workplace`, { headers: { cookie: session } }))
        if (request.response.status !== 200) throw new Error(`The authenticated request answered ${request.response.status}`)

        if (sample >= WARM_UP) {
          callbacks.push(callback.ms)
          requests.push(request.ms)
        }
      }
    } finally {
      await stopTree(server)
      await new Promise((resolve) => google.close(resolve))
    }

    const detail = (values: number[]) =>
      `whole request over loopback, an upper bound on CPU time. min ${Math.min(...values).toFixed(1)}, max ${Math.max(...values).toFixed(1)}`
    return [
      {
        label: `sign-in callback, median of ${SAMPLES}`,
        value: median(callbacks),
        unit: 'ms',
        budget: BUDGET_MS,
        detail: `${detail(callbacks)}. Includes the call to the token endpoint.`,
      },
      {
        label: `authenticated API request, median of ${SAMPLES}`,
        value: median(requests),
        unit: 'ms',
        budget: BUDGET_MS,
        detail: detail(requests),
      },
    ]
  },
}
