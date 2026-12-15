/**
 * Checks a deployed Backroom: health, migrations, sign-in, the cron, and the
 * real CPU time Cloudflare reports for the routes that matter, against the
 * free plan's 10 ms limit (8 ms is the budget the app aims for).
 *
 *   npm run rehearse -- https://backroom.your-name.workers.dev
 *   npm run rehearse -- <address> --session <cookie value>       also times the signed-in reads
 *   npm run rehearse -- <address> --session <value> --writes     also times a shift save (rehearsal deployments only)
 *   npm run rehearse -- <address> --watch 5                      prints the CPU time of everything you do in the app for 5 minutes
 *
 * It reads by default and changes nothing. `--writes` adds, edits and removes
 * one shift in a draft week in 2099, and runs only when the business name
 * contains "Rehearsal", so it can never touch a real business's schedule.
 * CPU times come from `wrangler tail`, which needs `npx wrangler login`.
 */
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { binPath, flag, repoRoot, spawnNode, stopTree } from './lib/run.ts'

export const CPU_BUDGET_MS = 8
export const CPU_LIMIT_MS = 10
const SESSION_COOKIE = '__Host-backroom_session'
const REHEARSAL = /rehearsal/i
const SCHEDULED_WAIT_MS = 130_000
const SETTLE_MS = 15_000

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
  stop(): Promise<void>
}

export interface RehearseWorld {
  fetch(url: string, init?: RequestInit): Promise<Response>
  startTail(): Promise<Tail>
  wait(ms: number): Promise<void>
  localMigrations(): Promise<number>
  log(line: string): void
}

export interface RehearseOptions {
  url: string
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
  if (cpuMs === null) return 'not reported: read it in the dashboard under Workers, backroom, Metrics'
  if (cpuMs <= CPU_BUDGET_MS) return `within the ${CPU_BUDGET_MS} ms budget`
  if (cpuMs <= CPU_LIMIT_MS) return `over the ${CPU_BUDGET_MS} ms budget, under the ${CPU_LIMIT_MS} ms limit`
  return `OVER the ${CPU_LIMIT_MS} ms limit`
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

  const tail = await world.startTail()
  const timed: Timed[] = [{ label: 'health', method: 'GET', path: '/api/health' }]
  try {
    await getJson('/api/health')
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
        if (!writesAllowed(boot.body.businessName ?? null)) {
          check('writes', false, `refused: the business is called "${boot.body.businessName}". Writes run only when its name contains "Rehearsal".`)
        } else if (locationId) {
          const shift = { locationId, personId: boot.body.viewer.personId, date: '2099-12-30', starts: 540, ends: 1020, note: 'Rehearsal', override: true }
          const created = await getJson<{ shift: { id: string; version: number } }>('/api/schedule/shifts', true, { method: 'POST', body: JSON.stringify(shift) })
          const id = created.body?.shift.id
          timed.push({ label: 'shift save (new)', method: 'POST', path: '/api/schedule/shifts' })
          if (id) {
            const { locationId: _unused, ...update } = shift
            await getJson(`/api/schedule/shifts/${id}`, true, { method: 'PUT', body: JSON.stringify({ ...update, version: 1, ends: 1080 }) })
            await getJson(`/api/schedule/shifts/${id}?version=2`, true, { method: 'DELETE' })
            timed.push({ label: 'shift save (edit)', method: 'PUT', path: `/api/schedule/shifts/${id}` })
          }
          check('writes', created.status === 201, `a shift in 2099 was added, edited and removed (answered ${created.status})`)
        }
      }
    }

    await world.wait(SETTLE_MS)
    world.log('\nCPU time Cloudflare reported:')
    let over = false
    for (const route of timed) {
      const seen = tail.events.filter((event) => event.kind === 'request' && event.method === route.method && event.path === route.path)
      const worst = seen.reduce<number | null>((max, event) => (event.cpuMs === null ? max : Math.max(max ?? 0, event.cpuMs)), null)
      if (worst !== null && worst > CPU_LIMIT_MS) over = true
      world.log(`  ${route.label.padEnd(18)} ${seen.length === 0 ? 'no tail event seen' : `${worst ?? '?'} ms, ${verdict(worst)}`}`)
    }
    if (over) check('cpu', false, `a route went over ${CPU_LIMIT_MS} ms`)

    if (options.waitForCron) {
      world.log('\nWaiting up to two minutes for the cron to run…')
      const deadline = SCHEDULED_WAIT_MS
      let waited = 0
      while (!tail.events.some((event) => event.kind === 'scheduled') && waited < deadline) {
        await world.wait(5_000)
        waited += 5_000
      }
      const run = tail.events.find((event) => event.kind === 'scheduled')
      check('cron', Boolean(run), run ? `ran (${run.outcome}), ${run.cpuMs ?? '?'} ms CPU, ${verdict(run.cpuMs)}` : 'no scheduled run in two minutes: check Triggers in the dashboard')
      if (run?.cpuMs && run.cpuMs > CPU_LIMIT_MS) check('cron cpu', false, `${run.cpuMs} ms`)
    }

    if (options.watchMinutes > 0) {
      world.log(`\nWatching for ${options.watchMinutes} minutes. Save a shift, approve a trade, enter a PIN on the tablet, open Today and the log trend.`)
      let shown = tail.events.length
      for (let elapsed = 0; elapsed < options.watchMinutes * 60_000; elapsed += 5_000) {
        await world.wait(5_000)
        for (const event of tail.events.slice(shown)) {
          world.log(`  ${event.kind === 'scheduled' ? 'cron' : `${event.method} ${event.path}`} ${event.cpuMs ?? '?'} ms, ${verdict(event.cpuMs)}`)
        }
        shown = tail.events.length
      }
    }
  } finally {
    await tail.stop()
  }

  const failed = checks.filter((each) => !each.ok)
  world.log(failed.length === 0 ? '\nEvery check passed.' : `\n${failed.length} checks failed: ${failed.map((each) => each.name).join(', ')}`)
  return failed.length === 0
}

function realWorld(): RehearseWorld {
  return {
    fetch: (url, init) => fetch(url, init),
    async startTail() {
      const child = spawnNode(binPath('wrangler'), ['tail', '--format', 'json'])
      const events: TailEvent[] = []
      let buffer = ''
      child.stdout?.on('data', (chunk: Buffer) => {
        const { objects, rest } = splitJsonObjects(buffer + chunk.toString())
        buffer = rest
        for (const object of objects) {
          const event = readTailItem(object)
          if (event) events.push(event)
        }
      })
      // The tail needs a moment to connect before the first request is worth sending.
      await new Promise((resolve) => setTimeout(resolve, 8_000))
      return { events, stop: () => stopTree(child) }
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
    console.error('Usage: npm run rehearse -- https://backroom.your-name.workers.dev [--session <cookie value>] [--writes] [--watch <minutes>] [--no-cron]')
    process.exit(2)
  }
  const passed = await rehearse(realWorld(), {
    url,
    session: flag('session') ?? process.env.BACKROOM_SESSION ?? null,
    writes: args.includes('--writes'),
    watchMinutes: Number(flag('watch') ?? 0),
    waitForCron: !args.includes('--no-cron'),
  })
  process.exit(passed ? 0 : 1)
}
