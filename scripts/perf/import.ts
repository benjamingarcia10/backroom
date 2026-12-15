import type { AddressInfo } from 'node:net'
import { createFakeGoogle } from '../fake-google.ts'
import { demo } from '../fixtures/demo.ts'
import { IMPORT_CHUNK_ROWS, type ImportMapping } from '../../src/shared/importFormat.ts'
import type { ImportCommitResponse, ImportPreviewResponse } from '../../src/shared/api.ts'
import { addDays, todayIn } from '../../src/shared/time.ts'
import { PERF_IMPORT_PORT } from '../lib/ports.ts'
import { build, freshState, startPreview } from '../lib/local-server.ts'
import { descendantCpuMs } from '../lib/process-cpu.ts'
import { stopTree } from '../lib/run.ts'
import { signIn } from '../lib/sign-in.ts'
import { median, type Measurement, type Probe } from './types.ts'

const STATE_DIR = '.wrangler/perf-import'
const ROWS = 750
const PREVIEW_BUDGET_MS = 3_000
const COMMIT_BUDGET_MS = 10_000
const CPU_BUDGET_MS = 8
/** A stored shift writes its row and three index entries. */
const WRITES_PER_SHIFT = 4
/** The audit record and its two indexes, and the weeks a part makes, at most one per day of it with their unique index. */
const WRITES_PER_PART = 3
const ROW_WRITE_BUDGET = 500
const WINDOWS = 5
const PASSES_PER_WINDOW = 5
const REQUESTS_PER_IMPORT_WINDOW = 50

/**
 * A year of invented history, 750 rows, previewed and imported part by part
 * the way the page does it, against the built Worker and the demo business.
 * The plan's rule is the wall clock for the whole file and the rows one
 * request writes. CPU is read from the runtime process around windows of
 * requests and reported without failing: it counts the local database's
 * writes, which D1 does outside the Worker, and swings with whatever else
 * the machine runs. `npm run rehearse` reads the real figure from Cloudflare.
 */
export const importProbe: Probe = {
  name: 'import',
  async run() {
    await build()
    await freshState(STATE_DIR, 'demo')
    const google = createFakeGoogle()
    await new Promise<void>((resolve) => google.listen(0, '127.0.0.1', resolve))
    const googleBase = `http://127.0.0.1:${(google.address() as AddressInfo).port}`
    const server = await startPreview({ port: PERF_IMPORT_PORT, stateDir: STATE_DIR, googleBase })
    const app = `http://127.0.0.1:${PERF_IMPORT_PORT}`
    const owner = demo.people.find((person) => person.role === 'owner')?.email ?? ''
    const names = demo.people.filter((person) => person.state === 'active').map((person) => person.displayName)
    const last = addDays(todayIn(demo.business.timeZone), -60)
    /** Two shifts a day going back from `end`, by different people. */
    const history = (count: number, end: string) =>
      Array.from({ length: count }, (_, index) => ({
        line: index + 2,
        cells: [addDays(end, -Math.floor(index / 2)), names[index % names.length] ?? '', index % 2 === 0 ? '9-1' : '2-6', index % 4 < 2 ? 'Main Street' : 'Riverside'],
      }))
    const partsOf = (rows: ReturnType<typeof history>) =>
      Array.from({ length: Math.ceil(rows.length / IMPORT_CHUNK_ROWS) }, (_, index) => rows.slice(index * IMPORT_CHUNK_ROWS, (index + 1) * IMPORT_CHUNK_ROWS))
    const rows = history(ROWS, last)
    const mapping: ImportMapping = { date: 0, person: 1, start: null, end: null, times: 2, location: 3, note: null }
    const parts = partsOf(rows)

    try {
      const cookie = await signIn(app, googleBase, owner)
      const send = async <Answer>(path: string, part: typeof rows): Promise<Answer> => {
        const response = await fetch(`${app}/api/import/${path}`, {
          method: 'POST',
          headers: { cookie, origin: app, 'content-type': 'application/json' },
          body: JSON.stringify({ mapping, options: { year: null, dayFirst: false, morningFrom: 7, locationId: null }, choices: { people: {}, locations: {} }, rows: part }),
        })
        if (!response.ok) throw new Error(`${path} answered ${response.status}: ${await response.text()}`)
        return (await response.json()) as Answer
      }
      const cpuNow = () => descendantCpuMs(server.pid ?? 0, 'workerd')

      // The wall clock is taken on its own, because reading process CPU takes far longer than a request.
      let started = performance.now()
      let creatable = 0
      for (const part of parts) creatable += (await send<ImportPreviewResponse>('preview', part)).rows.filter((row) => row.status === 'create').length
      const previewMs = performance.now() - started
      if (creatable !== ROWS) throw new Error(`The preview found ${creatable} shifts to add, not ${ROWS}`)

      // The runtime's CPU clock moves in coarse steps, so each window holds many requests.
      const previewCpu: number[] = []
      for (let window = 0; window < WINDOWS; window++) {
        const before = await cpuNow()
        for (let pass = 0; pass < PASSES_PER_WINDOW; pass++) for (const part of parts) await send('preview', part)
        previewCpu.push(((await cpuNow()) - before) / (parts.length * PASSES_PER_WINDOW))
      }

      // What any request costs the local runtime, for comparison: a health check reads one row.
      const floorCpu: number[] = []
      for (let window = 0; window < WINDOWS; window++) {
        const before = await cpuNow()
        for (let index = 0; index < parts.length * PASSES_PER_WINDOW; index++) await (await fetch(`${app}/api/health`)).arrayBuffer()
        floorCpu.push(((await cpuNow()) - before) / (parts.length * PASSES_PER_WINDOW))
      }

      started = performance.now()
      let created = 0
      let most = 0
      for (const part of parts) {
        const answer = await send<ImportCommitResponse>('commit', part)
        created += answer.created
        most = Math.max(most, answer.created)
      }
      const commitMs = performance.now() - started
      if (created !== ROWS) throw new Error(`The import added ${created} shifts, not ${ROWS}`)

      // Each window imports history nobody has imported yet, further back than the last.
      const commitCpu: number[] = []
      let end = addDays(last, -Math.ceil(ROWS / 2))
      for (let window = 0; window < WINDOWS; window++) {
        const fresh = partsOf(history(IMPORT_CHUNK_ROWS * REQUESTS_PER_IMPORT_WINDOW, end))
        end = addDays(end, -Math.ceil((IMPORT_CHUNK_ROWS * REQUESTS_PER_IMPORT_WINDOW) / 2))
        const before = await cpuNow()
        for (const part of fresh) {
          const answer = await send<ImportCommitResponse>('commit', part)
          most = Math.max(most, answer.created)
          if (answer.created !== part.length) throw new Error(`A part added ${answer.created} of ${part.length} shifts`)
        }
        commitCpu.push(((await cpuNow()) - before) / fresh.length)
      }
      const weeksPerPart = Math.ceil(IMPORT_CHUNK_ROWS / 2 / 7) + 1

      const measurements: Measurement[] = [
        { label: `Preview of ${ROWS} rows in ${parts.length} requests, wall clock`, value: previewMs, unit: 'ms', budget: PREVIEW_BUDGET_MS },
        { label: `Import of ${ROWS} rows in ${parts.length} requests, wall clock`, value: commitMs, unit: 'ms', budget: COMMIT_BUDGET_MS },
        {
          label: `Preview, runtime CPU per request, median of ${WINDOWS} windows of ${parts.length * PASSES_PER_WINDOW} requests`,
          value: median(previewCpu),
          unit: 'ms',
          budget: CPU_BUDGET_MS,
          informational: true,
          detail: `Windows: ${previewCpu.map((ms) => ms.toFixed(1)).join(', ')}. /api/health took a median of ${median(floorCpu).toFixed(1)} ms in the same run (windows: ${floorCpu.map((ms) => ms.toFixed(1)).join(', ')}). The runtime's CPU includes the local database's own work, which D1 does outside the Worker when deployed.`,
        },
        {
          label: `Import of new history, runtime CPU per request, median of ${WINDOWS} windows of ${REQUESTS_PER_IMPORT_WINDOW} requests`,
          value: median(commitCpu),
          unit: 'ms',
          budget: CPU_BUDGET_MS,
          informational: true,
          detail: `Windows: ${commitCpu.map((ms) => ms.toFixed(1)).join(', ')}.`,
        },
        {
          label: 'Rows one import request writes, at most (shifts x 4, plus its weeks and audit record)',
          value: most * WRITES_PER_SHIFT + weeksPerPart * 2 + WRITES_PER_PART,
          unit: 'rows',
          budget: ROW_WRITE_BUDGET,
          detail: `The largest request added ${most} shifts. No calendar is connected in the demo, so no outbox rows; with one, only upcoming shifts in published weeks add one each.`,
        },
      ]
      return measurements
    } finally {
      await stopTree(server)
      await new Promise((resolve) => google.close(resolve))
    }
  },
}
