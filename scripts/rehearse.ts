/**
 * Checks a deployed Backroom: health, migrations, sign-in, the cron, and the
 * real CPU time Cloudflare reports for the routes that matter, against the
 * free plan's 10 ms limit (8 ms is the budget the app aims for).
 *
 *   npm run rehearse -- https://backroom.your-name.workers.dev
 *   npm run rehearse -- <address> --worker <name>    the Worker to tail, when the address is not <name>.<you>.workers.dev
 *   npm run rehearse -- <address> --watch 5          prints the CPU time of everything you do in the app for 5 minutes
 *   npm run rehearse -- <address> --writes           with BACKROOM_SESSION set, also times a shift save (rehearsal copies only)
 *
 * BACKROOM_SESSION, an owner's session cookie value, also times the
 * signed-in reads. It is read from the environment so it stays out of shell
 * history; `--session <value>` works too, with a warning.
 *
 * It reads by default and changes nothing. `--writes` adds, edits and removes
 * one shift on 2099-12-30, and runs only when the business name contains
 * "Rehearsal", so it can never touch a real business's schedule. Whatever
 * happens, it then removes any shift it made and ends by listing what it
 * made and whether each thing is gone, failing if anything is left.
 * CPU times come from `wrangler tail`, which needs `npx wrangler login`.
 */
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readRepoConfig, resolveCopy, SOURCE_SAID, Stop, type RepoConfig } from './lib/copy.ts'
import { binPath, flag, repoRoot, spawnNode, stopTree, wrangler, type RunResult } from './lib/run.ts'

export const CPU_BUDGET_MS = 8
export const CPU_LIMIT_MS = 10
const SESSION_COOKIE = '__Host-backroom_session'
const REHEARSAL = /rehearsal/i
const SCHEDULED_WAIT_MS = 130_000
const SETTLE_MS = 15_000
const REHEARSAL_DATE = '2099-12-30'
const REHEARSAL_NOTE = 'Backroom rehearsal check'

export interface TailEvent {
  kind: 'request' | 'scheduled'
  method: string | null
  path: string | null
  status: number | null
  outcome: string
  cpuMs: number | null
  wallMs: number | null
}

export interface Tail {
  events: TailEvent[]
  /** What the tail printed if it stopped before it was asked to, else null. */
  failure(): string | null
  stop(): Promise<void>
}

export interface RehearseWorld {
  fetch(url: string, init?: RequestInit): Promise<Response>
  /** Reads from Cloudflare which database the Worker uses, the way setup and deploy do. */
  wrangler(args: string[]): Promise<RunResult>
  /** The Worker and database wrangler.jsonc in this folder names. */
  configured(): Promise<RepoConfig>
  startTail(worker: string): Promise<Tail>
  wait(ms: number): Promise<void>
  localMigrations(): Promise<number>
  log(line: string): void
}

export interface RehearseOptions {
  url: string
  /** The Worker to tail. Read from a workers.dev address when not given. */
  worker: string | null
  session: string | null
  writes: boolean
  watchMinutes: number
  waitForCron: boolean
}

interface Check {
  name: string
  ok: boolean
  detail: string
}

interface Timed {
  label: string
  method: string
  path: string
}

interface ShiftRef {
  id: string
  personId: string
  date: string
  note: string | null
  version: number
}

/** The Worker behind a `<name>.<subdomain>.workers.dev` address, or null for any other address. */
export function workerFromAddress(url: string): string | null {
  return new URL(url).hostname.match(/^([a-z0-9-]+)\.[a-z0-9-]+\.workers\.dev$/)?.[1] ?? null
}

/** Splits the stream `wrangler tail --format json` prints into whole JSON objects, keeping any unfinished one for later. */
export function splitJsonObjects(buffer: string): { objects: unknown[]; rest: string } {
  const objects: unknown[] = []
  let depth = 0
  let start = -1
  let inString = false
  let escaped = false
  for (let index = 0; index < buffer.length; index += 1) {
    const char = buffer[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '{') {
      if (depth === 0) start = index
      depth += 1
    } else if (char === '}' && depth > 0) {
      depth -= 1
      if (depth === 0 && start !== -1) {
        try {
          objects.push(JSON.parse(buffer.slice(start, index + 1)))
        } catch {
          // A line that only looked like JSON, such as a log message. Skip it.
        }
        start = -1
      }
    }
  }
  return { objects, rest: depth > 0 && start !== -1 ? buffer.slice(start) : '' }
}

/** One tail item as the rehearsal reads it. Cloudflare names the CPU time `cpuTime`, in milliseconds. */
export function readTailItem(item: unknown): TailEvent | null {
  if (!item || typeof item !== 'object') return null
  const raw = item as { event?: Record<string, unknown> | null; outcome?: string; cpuTime?: number; wallTime?: number }
  const event = raw.event ?? {}
  const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null)
  const base = { outcome: raw.outcome ?? 'unknown', cpuMs: number(raw.cpuTime), wallMs: number(raw.wallTime) }
  if ('cron' in event || 'scheduledTime' in event) return { kind: 'scheduled', method: null, path: null, status: null, ...base }
  const request = event.request as { url?: string; method?: string } | undefined
  if (!request?.url) return null
  const response = event.response as { status?: number } | undefined
  const url = new URL(request.url)
  return { kind: 'request', method: request.method ?? 'GET', path: url.pathname, status: number(response?.status), ...base }
}

export function verdict(cpuMs: number | null): string {
  if (cpuMs === null) return 'not reported: read it in the dashboard under Workers, your Worker, Metrics'
  if (cpuMs <= CPU_BUDGET_MS) return `within the ${CPU_BUDGET_MS} ms budget`
  if (cpuMs <= CPU_LIMIT_MS) return `over the ${CPU_BUDGET_MS} ms budget, under the ${CPU_LIMIT_MS} ms limit`
  return `OVER the ${CPU_LIMIT_MS} ms limit`
}

/** Finds the Worker's database the one way every script does, and fails the rehearsal when it is not provably the copy's own. */
async function checkDatabase(world: RehearseWorld, worker: string, check: (name: string, ok: boolean, detail: string) => void): Promise<boolean> {
  try {
    const copy = await resolveCopy(world.wrangler, { name: worker, config: await world.configured(), command: `npm run deploy -- --name ${worker}` })
    const found = copy.secrets !== null
    check(
      'database',
      found,
      found
        ? `${worker} uses the database ${copy.database.name}, ${SOURCE_SAID[copy.source]}${copy.state.owner === worker ? ', and it is marked as its own' : '; it is empty and not marked yet, which the next npm run deploy does'}`
        : `Cloudflare has no Worker called ${worker} on the account you are signed in to. Pass --worker <name> if the address is not <name>.<you>.workers.dev.`,
    )
    return found
  } catch (error) {
    if (!(error instanceof Stop)) throw error
    check('database', false, error.message)
    return false
  }
}

/** Writes run only against a deployment whose business name says it is a rehearsal. */
export function writesAllowed(businessName: string | null): boolean {
  return businessName !== null && REHEARSAL.test(businessName)
}

export async function rehearse(world: RehearseWorld, options: RehearseOptions): Promise<boolean> {
  const base = options.url.replace(/\/$/, '')
  const origin = new URL(base).origin
  const headers = (write = false): Record<string, string> => ({
    ...(options.session ? { cookie: `${SESSION_COOKIE}=${options.session}` } : {}),
    ...(write ? { origin, 'content-type': 'application/json' } : {}),
  })
  const checks: Check[] = []
  const check = (name: string, ok: boolean, detail: string) => {
    checks.push({ name, ok, detail })
    world.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`)
  }
  const getJson = async <Value>(route: string, write = false, init: RequestInit = {}): Promise<{ status: number; body: Value | null }> => {
    const response = await world.fetch(`${base}${route}`, { ...init, headers: headers(write), redirect: 'manual' })
    const text = await response.text()
    try {
      return { status: response.status, body: JSON.parse(text) as Value }
    } catch {
      return { status: response.status, body: null }
    }
  }

  world.log(`Rehearsing ${base}\n`)
  const health = await getJson<{ ok: boolean; migrations: number }>('/api/health')
  const expected = await world.localMigrations()
  check('health', health.status === 200 && health.body?.ok === true, `answered ${health.status}`)
  check('migrations', health.body?.migrations === expected, `${health.body?.migrations ?? 'none'} applied, ${expected} in this copy of the code`)

  const boot = await getJson<{ setup: boolean; businessName: string | null; viewer: { personId: string } | null }>('/api/bootstrap')
  check('setup', boot.status === 200, boot.body?.setup ? `done, for ${boot.body.businessName}` : 'not run yet: the first visit opens the setup wizard')
  if (options.session) check('session', Boolean(boot.body?.viewer), boot.body?.viewer ? 'signed in' : 'the session value was not accepted; sign in again and copy it afresh')

  const start = await world.fetch(`${base}/api/auth/google/start`, { redirect: 'manual' })
  const location = start.headers.get('location') ?? ''
  check('sign-in start', start.status >= 300 && start.status < 400 && location.startsWith('https://accounts.google.com/'), location ? `redirects to ${new URL(location).host}` : `answered ${start.status}`)

  const worker = options.worker ?? workerFromAddress(base)
  const ownDatabase = worker ? await checkDatabase(world, worker, check) : false
  const tail = worker ? await world.startTail(worker) : null
  if (!worker) check('cpu', false, `No CPU figures: ${base} is not a workers.dev address, so the Worker name cannot be read from it. Pass --worker <name>.`)
  const timed: Timed[] = [{ label: 'health', method: 'GET', path: '/api/health' }]
  let wrote: { locationId: string; personId: string } | null = null
  let leftBehind: ShiftRef[] = []
  try {
    await getJson('/api/health')
    if (options.writes && !(options.session && boot.body?.viewer)) {
      check('writes', false, `refused: --writes needs a signed-in owner. ${options.session ? 'The session was not accepted; sign in again and copy it afresh.' : 'Set BACKROOM_SESSION (docs/deploy.md shows how) and run it again.'}`)
    }
    if (options.session && boot.body?.viewer) {
      const today = new Date().toISOString().slice(0, 10)
      const place = await getJson<{ locations: Array<{ id: string }> }>('/api/workplace')
      const locationId = place.body?.locations[0]?.id
      timed.push({ label: 'workplace', method: 'GET', path: '/api/workplace' })
      if (locationId) {
        await getJson(`/api/schedule/week?location=${locationId}&date=${today}`)
        timed.push({ label: 'week read', method: 'GET', path: '/api/schedule/week' })
      }
      await getJson('/api/tasks/today')
      timed.push({ label: 'Today', method: 'GET', path: '/api/tasks/today' })
      const fields = await getJson<{ fields: Array<{ id: string; kind: string }> }>('/api/log/fields')
      const numeric = fields.body?.fields.find((field) => field.kind === 'number')
      if (numeric) {
        const from = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10)
        await getJson(`/api/log/trend?fieldId=${numeric.id}&from=${from}&to=${today}`)
        timed.push({ label: 'log trend', method: 'GET', path: '/api/log/trend' })
      }

      if (options.writes) {
        if (!ownDatabase) {
          check('writes', false, 'refused: the scripts could not confirm which database this copy uses and that it is its own (see the database line above).')
        } else if (!writesAllowed(boot.body.businessName ?? null)) {
          check('writes', false, `refused: the business is called "${boot.body.businessName}". Writes run only when its name contains "Rehearsal".`)
        } else if (!locationId) {
          check('writes', false, 'refused: the business has no location to put a shift in')
        } else {
          const personId = boot.body.viewer.personId
          const shift = { locationId, personId, date: REHEARSAL_DATE, starts: 540, ends: 1020, note: REHEARSAL_NOTE, override: true }
          wrote = { locationId, personId }
          try {
            const created = await getJson<{ shift: ShiftRef }>('/api/schedule/shifts', true, { method: 'POST', body: JSON.stringify(shift) })
            timed.push({ label: 'shift save (new)', method: 'POST', path: '/api/schedule/shifts' })
            const saved = created.body?.shift
            if (created.status !== 201 || !saved) throw new Error(`the add answered ${created.status}`)
            const { locationId: _unused, ...update } = shift
            const edited = await getJson<{ shift: ShiftRef }>(`/api/schedule/shifts/${saved.id}`, true, { method: 'PUT', body: JSON.stringify({ ...update, version: saved.version, ends: 1080 }) })
            timed.push({ label: 'shift save (edit)', method: 'PUT', path: `/api/schedule/shifts/${saved.id}` })
            if (edited.status !== 200 || !edited.body) throw new Error(`the edit answered ${edited.status}`)
            const removed = await getJson(`/api/schedule/shifts/${saved.id}?version=${edited.body.shift.version}`, true, { method: 'DELETE' })
            if (removed.status !== 200) throw new Error(`the removal answered ${removed.status}`)
            check('writes', true, `added, edited and removed a shift on ${REHEARSAL_DATE}`)
          } catch (error) {
            check('writes', false, error instanceof Error ? error.message : String(error))
          }
        }
      }
    }

    if (tail) {
      await world.wait(SETTLE_MS)
      world.log('\nCPU time Cloudflare reported:')
      let over = false
      for (const route of timed) {
        const seen = tail.events.filter((event) => event.kind === 'request' && event.method === route.method && event.path === route.path)
        const worst = seen.reduce<number | null>((max, event) => (event.cpuMs === null ? max : Math.max(max ?? 0, event.cpuMs)), null)
        if (worst !== null && worst > CPU_LIMIT_MS) over = true
        world.log(`  ${route.label.padEnd(18)} ${seen.length === 0 ? 'no CPU figure: the tail saw no request for it' : `${worst ?? '?'} ms, ${verdict(worst)}`}`)
      }
      if (over) check('cpu', false, `a route went over ${CPU_LIMIT_MS} ms`)
      if (tail.events.length === 0) {
        const failure = tail.failure()
        check(
          'cpu',
          false,
          failure
            ? `No CPU figures. The tail of ${worker} stopped: ${failure.trim().split(/\r?\n/).at(-1)}`
            : `No CPU figures: the tail of ${worker} saw no events. Check that ${worker} is the Worker behind ${base} (pass --worker <name> if not) and that npx wrangler whoami shows the account it is on.`,
        )
        if (failure) world.log(`The tail of ${worker} stopped: ${failure.trim()}`)
      }
    }

    if (options.waitForCron && tail) {
      world.log('\nWaiting up to two minutes for the cron to run…')
      let waited = 0
      while (!tail.events.some((event) => event.kind === 'scheduled') && waited < SCHEDULED_WAIT_MS) {
        await world.wait(5_000)
        waited += 5_000
      }
      const run = tail.events.find((event) => event.kind === 'scheduled')
      check('cron', Boolean(run), run ? `ran (${run.outcome}), ${run.cpuMs ?? '?'} ms CPU, ${verdict(run.cpuMs)}` : 'no scheduled run in two minutes: check Triggers in the dashboard')
      if (run?.cpuMs && run.cpuMs > CPU_LIMIT_MS) check('cron cpu', false, `${run.cpuMs} ms`)
    }

    if (options.watchMinutes > 0 && tail) {
      world.log(
        `\nWatching for ${options.watchMinutes} minutes. Now, in the app: save a shift, approve a trade, enter a PIN on the tablet, open Today and the log trend, and import a schedule file (Settings, Schedule history).`,
      )
      let shown = tail.events.length
      for (let elapsed = 0; elapsed < options.watchMinutes * 60_000; elapsed += 5_000) {
        await world.wait(5_000)
        for (const event of tail.events.slice(shown)) {
          world.log(`  ${event.kind === 'scheduled' ? 'cron' : `${event.method} ${event.path}`} ${event.cpuMs ?? '?'} ms, ${verdict(event.cpuMs)}`)
        }
        shown = tail.events.length
      }
    }
  } catch (error) {
    check('run', false, `stopped early: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    // Nothing here may throw: the closing report below must always print.
    await tail?.stop().catch(() => undefined)
    if (wrote) {
      const { locationId, personId } = wrote
      leftBehind = await removeRehearsalShifts(getJson, locationId, personId).catch((error: unknown) => [
        { id: `unknown: the cleanup failed (${error instanceof Error ? error.message : String(error)})`, personId, date: REHEARSAL_DATE, note: REHEARSAL_NOTE, version: 0 },
      ])
    }
  }

  if (wrote) {
    world.log('\nWhat this rehearsal made:')
    world.log(leftBehind.length === 0 ? `- one shift on ${REHEARSAL_DATE}: removed` : `- one shift on ${REHEARSAL_DATE}: NOT removed (${leftBehind.map((each) => each.id).join(', ')}). Delete it in Schedule, week of ${REHEARSAL_DATE}.`)
    world.log('- the draft week holding it: kept, empty. The app has no way to delete a week; staff never see a draft week, and the next rehearsal uses the same one.')
    if (leftBehind.length > 0) check('left-behind', false, `${leftBehind.length} rehearsal shift still on ${REHEARSAL_DATE}`)
  }

  const failed = checks.filter((each) => !each.ok)
  world.log(failed.length === 0 ? '\nEvery check passed.' : `\n${failed.length} checks failed: ${failed.map((each) => each.name).join(', ')}`)
  return failed.length === 0
}

/**
 * Removes every rehearsal shift on the rehearsal date, read back from the
 * deployment rather than remembered, so a run that failed half way, or an
 * earlier one, is cleaned up too. Returns the ones still there.
 */
async function removeRehearsalShifts(
  getJson: <Value>(route: string, write?: boolean, init?: RequestInit) => Promise<{ status: number; body: Value | null }>,
  locationId: string,
  personId: string,
): Promise<ShiftRef[]> {
  const ours = async () => {
    const week = await getJson<{ shifts: ShiftRef[] }>(`/api/schedule/week?location=${locationId}&date=${REHEARSAL_DATE}`)
    return week.status === 200 && week.body ? week.body.shifts.filter((shift) => shift.date === REHEARSAL_DATE && shift.personId === personId && shift.note === REHEARSAL_NOTE) : null
  }
  const found = await ours()
  if (found === null) return [{ id: 'unknown: the week could not be read', personId, date: REHEARSAL_DATE, note: REHEARSAL_NOTE, version: 0 }]
  for (const shift of found) await getJson(`/api/schedule/shifts/${shift.id}?version=${shift.version}`, true, { method: 'DELETE' })
  if (found.length === 0) return []
  return (await ours()) ?? found
}

function realWorld(): RehearseWorld {
  return {
    fetch: (url, init) => fetch(url, init),
    wrangler: (args) => wrangler(args, { echo: false }),
    configured: () => readRepoConfig(),
    async startTail(worker) {
      const child = spawnNode(binPath('wrangler'), ['tail', worker, '--format', 'json'])
      const events: TailEvent[] = []
      let buffer = ''
      let printed = ''
      let stopping = false
      let failure: string | null = null
      child.stdout?.on('data', (chunk: Buffer) => {
        const { objects, rest } = splitJsonObjects(buffer + chunk.toString())
        buffer = rest
        for (const object of objects) {
          const event = readTailItem(object)
          if (event) events.push(event)
        }
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        printed = (printed + chunk.toString()).slice(-2_000)
      })
      child.on('close', (code) => {
        if (!stopping) failure = printed.trim() || `wrangler tail exited with code ${code}`
      })
      // The tail needs a moment to connect before the first request is worth sending.
      await new Promise((resolve) => setTimeout(resolve, 8_000))
      return {
        events,
        failure: () => failure,
        stop: () => {
          stopping = true
          return stopTree(child)
        },
      }
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    localMigrations: async () => (await readdir(path.join(repoRoot, 'migrations'))).filter((file) => file.endsWith('.sql')).length,
    log: (line) => console.log(line),
  }
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2)
  const url = args.find((arg) => arg.startsWith('https://') || arg.startsWith('http://'))
  if (!url) {
    console.error('Usage: npm run rehearse -- https://backroom.your-name.workers.dev [--worker <name>] [--writes] [--watch <minutes>] [--no-cron]\nSet BACKROOM_SESSION to an owner session cookie value to time the signed-in reads.')
    process.exit(2)
  }
  const sessionFlag = flag('session')
  if (sessionFlag) {
    console.warn('Warning: --session puts an owner sign-in in your shell history. Set BACKROOM_SESSION instead (docs/deploy.md shows how), and sign out of that browser session when you are done.\n')
  }
  const passed = await rehearse(realWorld(), {
    url,
    worker: flag('worker') ?? null,
    session: process.env.BACKROOM_SESSION || sessionFlag || null,
    writes: args.includes('--writes'),
    watchMinutes: Number(flag('watch') ?? 0),
    waitForCron: !args.includes('--no-cron'),
  })
  process.exit(passed ? 0 : 1)
}
