import type { AddressInfo } from 'node:net'
import { createFakeGoogle, type State } from '../fake-google.ts'
import { demo } from '../fixtures/demo.ts'
import { addDays, zonedInstant } from '../../src/shared/time.ts'
import { PERF_SYNC_PORT } from '../lib/ports.ts'
import { build, freshState, startPreview } from '../lib/local-server.ts'
import { descendantCpuMs } from '../lib/process-cpu.ts'
import { stopTree } from '../lib/run.ts'
import { cookieOf, signIn } from '../lib/sign-in.ts'
import { median, type Measurement, type Probe } from './types.ts'

const PORT = PERF_SYNC_PORT
const STATE_DIR = '.wrangler/perf-sync'
/** A Monday far from the demo's own weeks. */
const WEEK = '2032-05-03'
const CHANGES = 40
const WARM_UP = 10
const PAIRS = 10
const SAVES_PER_BATCH = 30
const SAVE_BUDGET_MS = 8
const ADDED_BUDGET_MS = 1
const ARRIVAL_BUDGET_MS = 10_000
const ACCOUNT = 'shop-calendars@example.com'

/**
 * What calendar sync costs a shift save, and how fast changes reach Google.
 *
 * Save CPU is read as the week probe reads it: the runtime process's CPU
 * clock around a batch of identical edits, divided by the batch. Batches
 * alternate between the calendar connected, when the save's outbox
 * statement queues a row, and not connected, when the same statement inserts
 * nothing, by taking the account row out and putting it back. Alternating
 * puts whatever else the machine is doing on both alike; the added cost is
 * the median of the paired differences.
 *
 * Arrival is the wall time from the first of 40 edits to the moment the fake
 * holds all 40 new times, with cron ticks fired back to back after the edits.
 * A tick sends at most 15 changes, so this takes three ticks, which the
 * every-minute cron spreads over about three minutes.
 */
export const sync: Probe = {
  name: 'sync',
  async run() {
    await build()
    await freshState(STATE_DIR, 'demo')
    const google = createFakeGoogle()
    await new Promise<void>((resolve) => google.listen(0, '127.0.0.1', resolve))
    const googleBase = `http://127.0.0.1:${(google.address() as AddressInfo).port}`
    const server = await startPreview({ port: PORT, stateDir: STATE_DIR, googleBase })
    const app = `http://127.0.0.1:${PORT}`
    const location = demo.locations[0]?.id ?? ''
    const ownerEmail = demo.people.find((person) => person.role === 'owner')?.email ?? ''
    const staff = demo.people.filter((person) => person.state === 'active').map((person) => person.id)

    try {
      const database = async (statement: string) => {
        const response = await fetch(`${app}/cdn-cgi/local/explorer/api/d1/database/DB/raw`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sql: statement }),
        })
        if (!response.ok) throw new Error(`The database answered ${response.status}: ${await response.text()}`)
        const answer = (await response.json()) as { result?: { results?: { rows?: unknown[][] } }[] }
        return answer.result?.at(-1)?.results?.rows ?? []
      }
      const state = async () => (await (await fetch(`${googleBase}/_state`)).json()) as State
      await database(`UPDATE business SET modules = json_insert(modules, '$[#]', 'calendar_sync')`)
      const owner = await signIn(app, googleBase, ownerEmail)
      const send = async (method: string, path: string, body: unknown, cookie = owner) => {
        const response = await fetch(`${app}${path}`, {
          method,
          headers: { cookie, origin: app, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (!response.ok) throw new Error(`${path} answered ${response.status}: ${await response.text()}`)
        return response
      }

      const weekId = `${location}_${WEEK}`
      await database(`INSERT INTO schedule_week (id, location_id, week_start, state, published_at) VALUES ('${weekId}', '${location}', '${WEEK}', 'published', '2032-01-01T00:00:00.000Z')`)
      const ids = Array.from({ length: CHANGES }, (_, index) => `perf-sync-${index}`)
      await database(
        `INSERT INTO shift (id, week_id, person_id, date, starts, ends) VALUES ${ids
          .map((id, index) => `('${id}', '${weekId}', '${staff[index % staff.length]}', '${addDays(WEEK, index % 7)}', ${(index % 20) * 60}, ${(index % 20) * 60 + 30})`)
          .join(', ')}`,
      )
      const versions = new Map(ids.map((id) => [id, 1]))
      const starts = new Map<string, number>()
      let minute = 0
      const edit = async (id: string) => {
        minute = (minute + 1) % 600
        const index = ids.indexOf(id)
        await send('PUT', `/api/schedule/shifts/${id}`, {
          personId: staff[index % staff.length],
          date: addDays(WEEK, index % 7),
          starts: 600 + minute,
          ends: 1300,
          version: versions.get(id),
          override: true,
        })
        versions.set(id, (versions.get(id) ?? 1) + 1)
        starts.set(id, 600 + minute)
      }
      const floor = async () => {
        await (await fetch(`${app}/api/health`)).arrayBuffer()
      }
      const cpuOf = async (request: () => Promise<void>) => {
        const before = await descendantCpuMs(server.pid ?? 0, 'workerd')
        for (let index = 0; index < SAVES_PER_BATCH; index++) await request()
        return ((await descendantCpuMs(server.pid ?? 0, 'workerd')) - before) / SAVES_PER_BATCH
      }
      const runCron = async () => {
        const response = await fetch(`${app}/cdn-cgi/local/scheduled?time=${Date.now()}`)
        if (!response.ok) throw new Error(`The scheduled handler answered ${response.status}`)
      }
      const drained = async () => Number((await database('SELECT count(*) FROM sync_outbox'))[0]?.[0]) === 0
      // Cron runs until the outbox is empty, so one batch's rows never fall in the next batch's count.
      const settle = async () => {
        for (let round = 0; round < 40 && !(await drained()); round++) {
          await new Promise((resolve) => setTimeout(resolve, 250))
          await runCron()
        }
      }
      // Connect the way the settings page does: the app's start, the fake's consent page, the app's callback.
      const start = await send('POST', '/api/calendar/connect', {})
      const pending = cookieOf(start, 'backroom_calendar')
      const authorize = ((await start.json()) as { url: string }).url
      const page = await (await fetch(authorize)).text()
      const requestId = /name="request" value="([^"]+)"/.exec(page)?.[1] ?? ''
      const approved = await fetch(`${googleBase}/_approve?request=${requestId}&email=${encodeURIComponent(ACCOUNT)}`, { redirect: 'manual' })
      const back = new URL(approved.headers.get('location') ?? '')
      const callback = await fetch(`${app}/api/calendar/callback${back.search}`, { headers: { cookie: `${owner}; ${pending}` }, redirect: 'manual' })
      if (!callback.headers.get('location')?.includes('calendar=connected')) throw new Error(`Connecting ended at ${callback.headers.get('location')}`)
      await settle()

      await database('CREATE TABLE perf_account AS SELECT * FROM calendar_account')
      const disconnected = () => database('DELETE FROM calendar_account')
      const connected = () => database('INSERT OR IGNORE INTO calendar_account SELECT * FROM perf_account')
      const target = ids[0] ?? ''
      for (let index = 0; index < WARM_UP; index++) await edit(target)
      const on: number[] = []
      const off: number[] = []
      const floors: number[] = []
      for (let pair = 0; pair < PAIRS; pair++) {
        await disconnected()
        off.push(await cpuOf(() => edit(target)))
        await connected()
        on.push(await cpuOf(() => edit(target)))
        floors.push(await cpuOf(floor))
        await settle()
      }
      const added = median(on.map((value, index) => value - (off[index] ?? 0)))

      const startedAt = performance.now()
      for (const id of ids) await edit(id)
      const expected = new Map(ids.map((id) => [`${Buffer.from(id).toString('hex')}v`, id]))
      const shiftOf = (eventId: string) => expected.get(eventId.slice(0, eventId.indexOf('v') + 1))
      let arrived = 0
      while (performance.now() - startedAt < ARRIVAL_BUDGET_MS * 3) {
        const calendars = Object.values((await state()).calendars)
        const latest = calendars.flatMap((calendar) => Object.values(calendar.events)).filter((event) => shiftOf(event.id) && event.status === 'confirmed')
        const fresh = latest.filter((event) => {
          const id = shiftOf(event.id) ?? ''
          const date = addDays(WEEK, ids.indexOf(id) % 7)
          return event.start?.dateTime === zonedInstant(date, starts.get(id) ?? -1, demo.business.timeZone).toISOString()
        })
        if (fresh.length === CHANGES && (await drained())) break
        await runCron()
      }
      arrived = performance.now() - startedAt
      const calls = (await state()).requests.filter((request) => request.path.startsWith('/calendar/')).length

      const measurements: Measurement[] = [
        {
          label: `shift save with calendar not connected, median runtime CPU per save over ${PAIRS} batches of ${SAVES_PER_BATCH}`,
          value: median(off),
          unit: 'ms',
          budget: SAVE_BUDGET_MS,
          detail: `batches: ${off.map((ms) => ms.toFixed(2)).join(', ')}. /api/health median ${median(floors).toFixed(2)} ms in the same run.`,
        },
        {
          label: 'shift save with calendar connected, its outbox row queued, same measure in alternate batches',
          value: median(on),
          unit: 'ms',
          budget: SAVE_BUDGET_MS,
          detail: `batches: ${on.map((ms) => ms.toFixed(2)).join(', ')}.`,
        },
        {
          label: 'CPU the outbox row adds to a save, median of the paired differences',
          value: added,
          unit: 'ms',
          budget: ADDED_BUDGET_MS,
        },
        {
          label: `${CHANGES} changes from the first edit to all of them in the fake Google, cron ticks back to back after the edits`,
          value: arrived,
          unit: 'ms',
          budget: ARRIVAL_BUDGET_MS,
          detail: `${calls} Calendar API requests in the whole probe.`,
        },
      ]
      return measurements
    } finally {
      await stopTree(server)
      await new Promise((resolve) => google.close(resolve))
    }
  },
}
