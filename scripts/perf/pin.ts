import type { AddressInfo } from 'node:net'
import { createFakeGoogle } from '../fake-google.ts'
import { PIN_SETS_PER_HOUR } from '../../src/shared/domain.ts'
import { todayIn } from '../../src/shared/time.ts'
import { demo } from '../fixtures/demo.ts'
import { PERF_PIN_PORT } from '../lib/ports.ts'
import { build, freshState, startPreview } from '../lib/local-server.ts'
import { descendantCpuMs } from '../lib/process-cpu.ts'
import { stopTree } from '../lib/run.ts'
import { cookieOf, signIn } from '../lib/sign-in.ts'
import type { Measurement, Probe } from './types.ts'

const PORT = PERF_PIN_PORT
const STATE_DIR = '.wrangler/perf-pin'
const WARM_UP = 20
/** The brief's fifty runs of the PIN check, each a batch so the CPU clock has something to measure. */
const BATCHES = 50
// The runtime's CPU clock ticks in steps of up to 15.6 ms on Windows, so a batch needs enough requests to make a step small.
const REQUESTS_PER_BATCH = 100
/** Other people holding PINs, so the reading shows that setting one does not depend on them. */
const PEOPLE_WITH_PINS = 60
const SET_BATCHES = 10
/** People who set PINs in the probe, each within the hourly limit in a batch. */
const SETTERS = Math.ceil(REQUESTS_PER_BATCH / PIN_SETS_PER_HOUR)
const CPU_BUDGET_MS = 8
const PIN = '6093'

function percentile(values: number[], fraction: number): number {
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)] ?? 0
}

/**
 * The CPU time of a PIN check on a shared device, and of setting a PIN.
 *
 * A manager sets a PIN, enrols a device, and the device then checks that PIN
 * in fifty batches of twenty requests, with the right PIN each time so every
 * check does the whole job: count the try against device and person, hash,
 * compare, record the acting person. The CPU figure reads the runtime
 * process's CPU clock around each batch, so it is an upper bound on what
 * Cloudflare bills. Right after each batch, a batch of /api/health reads the
 * floor any request costs the local runtime under the same load: parsing,
 * routing and logging that are not the Worker's code. The run fails when the
 * 95th percentile of a check's CPU above that floor is over 8 ms.
 *
 * Locally, D1 is SQLite inside the same process, so the clock also counts
 * the database work that Cloudflare runs outside the Worker and does not
 * bill. Two controls show how much: /api/health, the floor of any request,
 * and POST /api/device/lock, which passes the same guard and writes one row
 * but checks no PIN. The difference from the lock is what the PIN itself
 * costs: two more statements and one HMAC.
 *
 * Setting a PIN is measured too, with sixty other people holding PINs. It
 * hashes the new PIN once and compares it with nobody's. The hourly limit on
 * sets is lifted between batches, outside the timed part.
 */
export const pin: Probe = {
  name: 'pin',
  async run() {
    await build()
    await freshState(STATE_DIR, 'demo')
    const google = createFakeGoogle()
    await new Promise<void>((resolve) => google.listen(0, '127.0.0.1', resolve))
    const googleBase = `http://127.0.0.1:${(google.address() as AddressInfo).port}`
    const server = await startPreview({ port: PORT, stateDir: STATE_DIR, googleBase })
    const app = `http://127.0.0.1:${PORT}`
    const manager = demo.people.find((person) => person.role === 'manager')
    const place = demo.locations[0]
    if (!manager || !place) throw new Error('The demo has no manager or no location')
    const origin = { origin: app, 'content-type': 'application/json' }

    const sql = async (statement: string) => {
      const response = await fetch(`${app}/cdn-cgi/local/explorer/api/d1/database/DB/raw`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sql: statement }),
      })
      if (!response.ok) throw new Error(`SQL failed: ${await response.text()}`)
    }

    try {
      const values = Array.from({ length: PEOPLE_WITH_PINS }, (_, index) => {
        const id = `per-perf-pin-${index}`
        return `('${id}', '${id}@example.com', 'Probe person ${index}', 'staff', 'active', 'not-a-real-hash-${index}', 'salt-${index}')`
      })
      await sql(`INSERT INTO person (id, email, display_name, role, state, pin_hash, pin_salt) VALUES ${values.join(', ')}`)
      // A device takes PINs only from people on shift at its location.
      const today = todayIn(demo.business.timeZone)
      await sql(
        `INSERT INTO schedule_week (id, location_id, week_start, state, published_at) VALUES ('probe-week', '${place.id}', '${today}', 'published', '${today}T00:00:00Z')
          ON CONFLICT (location_id, week_start) DO UPDATE SET state = 'published'`,
      )
      await sql(
        `INSERT INTO shift (id, week_id, person_id, date, starts, ends)
          SELECT 'probe-shift', id, '${manager.id}', '${today}', 0, 1439 FROM schedule_week WHERE location_id = '${place.id}' AND week_start = '${today}'`,
      )

      const own = await signIn(app, googleBase, manager.email)
      const set = await fetch(`${app}/api/pin`, { method: 'PUT', headers: { ...origin, cookie: own }, body: JSON.stringify({ pin: PIN }) })
      if (!set.ok) throw new Error(`Setting the PIN answered ${set.status}`)

      const enrolling = await signIn(app, googleBase, manager.email)
      const enrolled = await fetch(`${app}/api/devices`, {
        method: 'POST',
        headers: { ...origin, cookie: enrolling },
        body: JSON.stringify({ name: 'Probe tablet', locationId: place.id }),
      })
      if (enrolled.status !== 201) throw new Error(`Enrolling answered ${enrolled.status}`)
      const device = cookieOf(enrolled, 'backroom_device')

      const check = async () => {
        const response = await fetch(`${app}/api/device/unlock`, {
          method: 'POST',
          headers: { ...origin, cookie: device },
          body: JSON.stringify({ personId: manager.id, pin: PIN }),
        })
        await response.arrayBuffer()
        if (!response.ok) throw new Error(`The PIN check answered ${response.status}`)
      }
      const setters: string[] = []
      for (let index = 0; index < SETTERS; index++) setters.push(await signIn(app, googleBase, `per-perf-pin-${index}@example.com`))
      let turn = 0
      const setAgain = async () => {
        const cookie = setters[turn++ % setters.length] ?? ''
        const response = await fetch(`${app}/api/pin`, { method: 'PUT', headers: { ...origin, cookie }, body: JSON.stringify({ pin: PIN }) })
        await response.arrayBuffer()
        if (!response.ok) throw new Error(`Setting the PIN answered ${response.status}`)
      }
      const liftSetLimit = () => sql("UPDATE audit_event SET at = '2000-01-01T00:00:00.000Z' WHERE action = 'person.pin_set'")
      const floor = async () => {
        await (await fetch(`${app}/api/health`)).arrayBuffer()
      }
      const lock = async () => {
        const response = await fetch(`${app}/api/device/lock`, { method: 'POST', headers: { ...origin, cookie: device } })
        await response.arrayBuffer()
        if (!response.ok) throw new Error(`Locking answered ${response.status}`)
      }
      const cpuOf = async (request: () => Promise<void>, count: number) => {
        const before = await descendantCpuMs(server.pid ?? 0, 'workerd')
        for (let index = 0; index < count; index++) await request()
        return ((await descendantCpuMs(server.pid ?? 0, 'workerd')) - before) / count
      }

      for (let index = 0; index < WARM_UP; index++) await check()
      const checks: number[] = []
      const floors: number[] = []
      const locks: number[] = []
      for (let batch = 0; batch < BATCHES; batch++) {
        checks.push(await cpuOf(check, REQUESTS_PER_BATCH))
        locks.push(await cpuOf(lock, REQUESTS_PER_BATCH))
        floors.push(await cpuOf(floor, REQUESTS_PER_BATCH))
      }
      const sets: number[] = []
      const setFloors: number[] = []
      for (let batch = 0; batch < SET_BATCHES; batch++) {
        await liftSetLimit()
        sets.push(await cpuOf(setAgain, REQUESTS_PER_BATCH))
        setFloors.push(await cpuOf(floor, REQUESTS_PER_BATCH))
      }
      const above = (samples: number[], under: number[]) => samples.map((ms, index) => ms - (under[index] ?? 0))

      const list = (samples: number[]) => samples.map((ms) => ms.toFixed(1)).join(', ')
      const measurements: Measurement[] = [
        {
          label: `PIN check, 95th percentile runtime CPU per request above the /api/health floor, over ${BATCHES} batches of ${REQUESTS_PER_BATCH}`,
          value: percentile(above(checks, floors), 0.95),
          unit: 'ms',
          budget: CPU_BUDGET_MS,
          detail: `an upper bound on billed CPU time, because local D1 runs inside the same process. Median above the floor ${percentile(above(checks, floors), 0.5).toFixed(1)} ms. Before taking away the floor: 95th percentile ${percentile(checks, 0.95).toFixed(1)} ms, median ${percentile(checks, 0.5).toFixed(1)} ms. Batches: ${list(checks)}. Floors: ${list(floors)}. /api/health had a 95th percentile of ${percentile(floors, 0.95).toFixed(1)} ms and a median of ${percentile(floors, 0.5).toFixed(1)} ms in the same run, so that much is the local runtime's own cost per request. POST /api/device/lock, the same guard and one write without a PIN, had a median of ${percentile(locks, 0.5).toFixed(1)} ms (95th percentile ${percentile(locks, 0.95).toFixed(1)} ms), so the PIN itself adds about ${(percentile(checks, 0.5) - percentile(locks, 0.5)).toFixed(1)} ms at the median.`,
        },
        {
          label: `setting a PIN with ${PEOPLE_WITH_PINS + 1} people holding one, 95th percentile above the floor over ${SET_BATCHES} batches of ${REQUESTS_PER_BATCH}`,
          value: percentile(above(sets, setFloors), 0.95),
          unit: 'ms',
          budget: CPU_BUDGET_MS,
          detail: `Before taking away the floor: 95th percentile ${percentile(sets, 0.95).toFixed(1)} ms. Batches: ${list(sets)}. Floors: ${list(setFloors)}`,
        },
      ]
      return measurements
    } finally {
      await stopTree(server)
      await new Promise((resolve) => google.close(resolve))
    }
  },
}
