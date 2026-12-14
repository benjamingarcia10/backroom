import type { AddressInfo } from 'node:net'
import { createFakeGoogle } from '../fake-google.ts'
import { demo } from '../fixtures/demo.ts'
import { addDays } from '../../src/shared/time.ts'
import { PERF_TRADE_PORT } from '../lib/ports.ts'
import { build, freshState, startPreview } from '../lib/local-server.ts'
import { descendantCpuMs } from '../lib/process-cpu.ts'
import { stopTree } from '../lib/run.ts'
import { signIn } from '../lib/sign-in.ts'
import { median, type Measurement, type Probe } from './types.ts'

const PORT = PERF_TRADE_PORT
const STATE_DIR = '.wrangler/perf-trade'
/** A Monday far from the demo's own weeks. */
const FIRST_WEEK = '2033-01-03'
/** Three shifts a day that never overlap, so the taker can hold every one. */
const SLOTS = [
  [480, 720],
  [780, 1020],
  [1080, 1320],
] as const
const WARM_UP = 10
const BATCHES = 10
const APPROVALS_PER_BATCH = 30
const CPU_BUDGET_MS = 8

/**
 * Approving a trade, the request that moves a shift to the person who took
 * it, against the built Worker. Each approval is a different trade, because
 * an approved trade cannot be approved again. The CPU figure is the runtime's
 * own CPU clock around a batch of approvals. Between batches it measures
 * /api/health, the floor the local runtime costs per request, and a plain
 * shift edit through the same `updateShift`, so the figure can be read
 * against the write every schedule change already makes.
 */
export const trade: Probe = {
  name: 'trade',
  async run() {
    await build()
    await freshState(STATE_DIR, 'demo')
    const google = createFakeGoogle()
    await new Promise<void>((resolve) => google.listen(0, '127.0.0.1', resolve))
    const googleBase = `http://127.0.0.1:${(google.address() as AddressInfo).port}`
    const server = await startPreview({ port: PORT, stateDir: STATE_DIR, googleBase })
    const app = `http://127.0.0.1:${PORT}`
    const emailOf = (role: string, index: number) => demo.people.filter((person) => person.role === role && person.state === 'active')[index]
    const [manager, giver, taker] = [emailOf('manager', 0), emailOf('staff', 0), emailOf('staff', 1)]
    if (!manager || !giver || !taker) throw new Error('The demo fixture needs a manager and two active staff')
    const location = demo.locations[0]?.id ?? ''

    try {
      const cookies = {
        manager: await signIn(app, googleBase, manager.email),
        giver: await signIn(app, googleBase, giver.email),
        taker: await signIn(app, googleBase, taker.email),
      }
      const send = async <T>(cookie: string, path: string, body: unknown = {}): Promise<T> => {
        const response = await fetch(`${app}${path}`, {
          method: 'POST',
          headers: { cookie, origin: app, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (!response.ok) throw new Error(`${path} answered ${response.status}: ${await response.text()}`)
        return (await response.json()) as T
      }

      // One more shift than there are trades, kept out of them for the plain edits.
      const count = WARM_UP + BATCHES * APPROVALS_PER_BATCH + 1
      const days = Math.ceil(count / SLOTS.length)
      const shifts = Array.from({ length: days }, (_, day) => addDays(FIRST_WEEK, day))
        .flatMap((date) => SLOTS.map(([starts, ends]) => ({ locationId: location, personId: giver.id, date, starts, ends })))
        .slice(0, count)
      const ids: string[] = []
      for (const shift of shifts) ids.push((await send<{ shift: { id: string } }>(cookies.manager, '/api/schedule/shifts', shift)).shift.id)
      for (let week = 0; week * 7 < days; week++) {
        await send(cookies.manager, '/api/schedule/weeks/publish', { locationId: location, weekStart: addDays(FIRST_WEEK, week * 7) })
      }
      const editedId = ids.pop() ?? ''
      const trades: string[] = []
      for (const shiftId of ids) {
        const { id } = await send<{ id: string }>(cookies.giver, '/api/trades', { shiftId, toPersonId: null })
        await send(cookies.taker, `/api/trades/${id}/accept`)
        trades.push(id)
      }

      const approve = async () => {
        const id = trades.shift()
        if (!id) throw new Error('Ran out of trades to approve')
        const answer = await send<{ state: string }>(cookies.manager, `/api/trades/${id}/approve`)
        if (answer.state !== 'approved') throw new Error(`An approval answered ${answer.state}`)
      }
      const floor = async () => {
        await (await fetch(`${app}/api/health`)).arrayBuffer()
      }
      const edited = { id: editedId, version: 1, ...shifts.at(-1) }
      const edit = async () => {
        const { id, version, locationId: _locationId, ...fields } = edited
        const response = await fetch(`${app}/api/schedule/shifts/${id}`, {
          method: 'PUT',
          headers: { cookie: cookies.manager, origin: app, 'content-type': 'application/json' },
          body: JSON.stringify({ ...fields, version, note: `edit ${version}` }),
        })
        if (!response.ok) throw new Error(`A shift edit answered ${response.status}: ${await response.text()}`)
        edited.version = ((await response.json()) as { shift: { version: number } }).shift.version
      }
      const cpuOf = async (request: () => Promise<void>) => {
        const before = await descendantCpuMs(server.pid ?? 0, 'workerd')
        for (let index = 0; index < APPROVALS_PER_BATCH; index++) await request()
        return ((await descendantCpuMs(server.pid ?? 0, 'workerd')) - before) / APPROVALS_PER_BATCH
      }
      for (let index = 0; index < WARM_UP; index++) await approve()
      const cpu: number[] = []
      const floors: number[] = []
      const edits: number[] = []
      for (let batch = 0; batch < BATCHES; batch++) {
        cpu.push(await cpuOf(approve))
        floors.push(await cpuOf(floor))
        edits.push(await cpuOf(edit))
      }

      const measurements: Measurement[] = [
        {
          label: `approve-trade API, median runtime CPU per request over ${BATCHES} batches of ${APPROVALS_PER_BATCH}`,
          value: median(cpu),
          unit: 'ms',
          budget: CPU_BUDGET_MS,
          detail: `an upper bound on billed CPU time. Batches: ${cpu.map((ms) => ms.toFixed(1)).join(', ')}. For scale, /api/health took a median of ${median(floors).toFixed(1)} ms in the same run (batches: ${floors.map((ms) => ms.toFixed(1)).join(', ')}), so that much of the figure is the local runtime's own cost per request. A plain shift edit, the write under every approval, took a median of ${median(edits).toFixed(1)} ms (batches: ${edits.map((ms) => ms.toFixed(1)).join(', ')}).`,
        },
      ]
      return measurements
    } finally {
      await stopTree(server)
      await new Promise((resolve) => google.close(resolve))
    }
  },
}
