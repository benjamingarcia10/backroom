import { describe, expect, it } from 'vitest'
import { readTailItem, rehearse, splitJsonObjects, verdict, workerFromAddress, writesAllowed, type RehearseWorld, type TailEvent } from '../../scripts/rehearse.ts'

import { fakeCloudflare, UPSTREAM } from './fake-cloudflare.ts'

const ADDRESS = 'https://backroom.shop-name.workers.dev'

interface FakeOptions {
  businessName: string
  cpuMs?: number
  cron?: boolean
  migrations?: number
  /** The tail connects but reports nothing, and says why when it stopped. */
  quietTail?: string | null
  failEdit?: boolean
  failDelete?: boolean
  /** The network drops once the shift is added, for every request after it. */
  dropAfterAdd?: boolean
  /** Cloudflare will not show which database the Worker is bound to. */
  hiddenBinding?: boolean
}

/** A deployed Backroom that answers like the real one, keeps the shifts written to it, and has a tail that reports a CPU time for each request. */
function fakeDeployment(options: FakeOptions) {
  const requests: Array<{ method: string; path: string }> = []
  const events: TailEvent[] = []
  const tails: string[] = []
  const shifts = new Map<string, { id: string; personId: string; date: string; starts: number; ends: number; note: string | null; version: number }>()
  let made = 0
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const lines: string[] = []
  const cloud = fakeCloudflare()
  const copies = Promise.all([cloud.copy('backroom', 'backroom-db'), cloud.copy('corner-shop')])
  if (options.hiddenBinding) cloud.hideBinding('backroom')
  const world: RehearseWorld = {
    wrangler: async (args) => {
      await copies
      return cloud.wrangler(args)
    },
    configured: async () => UPSTREAM,
    async fetch(url, init) {
      if (options.dropAfterAdd && made > 0) throw new TypeError('fetch failed')
      const parsed = new URL(url)
      const method = init?.method ?? 'GET'
      requests.push({ method, path: parsed.pathname })
      if (options.quietTail === undefined) events.push({ kind: 'request', method, path: parsed.pathname, status: 200, outcome: 'ok', cpuMs: options.cpuMs ?? 2.5, wallMs: 20 })
      const signedIn = (init?.headers as Record<string, string> | undefined)?.cookie?.includes('good-session')
      const id = parsed.pathname.split('/').at(-1) ?? ''
      switch (true) {
        case parsed.pathname === '/api/health':
          return json({ ok: true, migrations: options.migrations ?? 12 })
        case parsed.pathname === '/api/bootstrap':
          return json({ setup: true, businessName: options.businessName, viewer: signedIn ? { personId: 'per-owner' } : null })
        case parsed.pathname === '/api/auth/google/start':
          return new Response(null, { status: 302, headers: { location: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x' } })
        case parsed.pathname === '/api/workplace':
          return json({ locations: [{ id: 'loc-1' }] })
        case parsed.pathname === '/api/log/fields':
          return json({ fields: [{ id: 'field-1', kind: 'number' }] })
        case parsed.pathname === '/api/schedule/week':
          return json({ state: 'draft', shifts: [...shifts.values()].filter((shift) => shift.date.slice(0, 7) === (parsed.searchParams.get('date') ?? '').slice(0, 7)) })
        case parsed.pathname === '/api/schedule/shifts' && method === 'POST': {
          const body = JSON.parse(String(init?.body)) as { personId: string; date: string; starts: number; ends: number; note: string }
          const shift = { id: `shift-${++made}`, personId: body.personId, date: body.date, starts: body.starts, ends: body.ends, note: body.note, version: 1 }
          shifts.set(shift.id, shift)
          return json({ shift }, 201)
        }
        case method === 'PUT': {
          const shift = shifts.get(id)
          if (options.failEdit || !shift) return json({ error: { code: 'internal' } }, 500)
          shift.version += 1
          return json({ shift })
        }
        case method === 'DELETE': {
          const shift = shifts.get(id)
          if (options.failDelete || !shift || String(shift.version) !== parsed.searchParams.get('version')) return json({ error: { code: 'stale' } }, options.failDelete ? 500 : 409)
          shifts.delete(id)
          return json({ ok: true })
        }
        default:
          return json({})
      }
    },
    async startTail(worker) {
      tails.push(worker)
      if (options.cron) events.push({ kind: 'scheduled', method: null, path: null, status: null, outcome: 'ok', cpuMs: 4, wallMs: 300 })
      return { events, failure: () => options.quietTail ?? null, stop: async () => undefined }
    },
    wait: async () => undefined,
    localMigrations: async () => 12,
    log: (line) => lines.push(line),
  }
  return { world, requests, lines, tails, shifts, cloud }
}

const base = { url: ADDRESS, worker: null, session: null, writes: false, watchMinutes: 0, waitForCron: true }

describe('npm run rehearse', () => {
  it('checks health, migrations, sign-in and the cron, and prints CPU time against the limits', async () => {
    const { world, lines } = fakeDeployment({ businessName: 'Corner Shop', cron: true })
    expect(await rehearse(world, base)).toBe(true)
    const output = lines.join('\n')
    expect(output).toContain('ok   migrations: 12 applied, 12 in this copy of the code')
    expect(output).toContain('ok   sign-in start: redirects to accounts.google.com')
    expect(output).toMatch(/health\s+2.5 ms, within the 8 ms budget/)
    expect(output).toContain('ok   cron: ran (ok), 4 ms CPU, within the 8 ms budget')
  })

  it('tails the Worker the workers.dev address names, or the one given with --worker', async () => {
    const named = fakeDeployment({ businessName: 'Corner Shop', cron: true })
    await rehearse(named.world, base)
    expect(named.tails).toEqual(['backroom'])
    const custom = fakeDeployment({ businessName: 'Corner Shop', cron: true })
    expect(await rehearse(custom.world, { ...base, url: 'https://staff.example.com', worker: 'corner-shop' })).toBe(true)
    expect(custom.tails).toEqual(['corner-shop'])
    expect(workerFromAddress('https://rehearsal-copy.shop-name.workers.dev/')).toBe('rehearsal-copy')
    expect(workerFromAddress('https://staff.example.com')).toBeNull()
  })

  it('says it has no CPU figure, and why, when it cannot tell which Worker to tail', async () => {
    const { world, lines, tails } = fakeDeployment({ businessName: 'Corner Shop', cron: true })
    expect(await rehearse(world, { ...base, url: 'https://staff.example.com' })).toBe(false)
    expect(tails).toEqual([])
    expect(lines.join('\n')).toContain('No CPU figures: https://staff.example.com is not a workers.dev address, so the Worker name cannot be read from it. Pass --worker <name>.')
  })

  it('says why when the tail saw nothing', async () => {
    const { world, lines } = fakeDeployment({ businessName: 'Corner Shop', quietTail: 'You are not authenticated. Please run `wrangler login`.' })
    expect(await rehearse(world, { ...base, waitForCron: false })).toBe(false)
    const output = lines.join('\n')
    expect(output).toMatch(/health\s+no CPU figure: the tail saw no request for it/)
    expect(output).toContain('The tail of backroom stopped: You are not authenticated.')
  })

  it('only reads by default, even when signed in', async () => {
    const { world, requests, lines } = fakeDeployment({ businessName: 'Rehearsal Shop', cron: true })
    await rehearse(world, { ...base, session: 'good-session' })
    expect(requests.every((request) => request.method === 'GET')).toBe(true)
    expect(lines.join('\n')).toMatch(/week read\s+2.5 ms/)
    expect(lines.join('\n')).toMatch(/log trend\s+2.5 ms/)
  })

  it('refuses writes against a deployment that does not call itself a rehearsal', async () => {
    const { world, requests, lines } = fakeDeployment({ businessName: 'Corner Shop', cron: true })
    expect(await rehearse(world, { ...base, session: 'good-session', writes: true })).toBe(false)
    expect(requests.filter((request) => request.method !== 'GET')).toEqual([])
    expect(lines.join('\n')).toContain('Writes run only when its name contains "Rehearsal"')
  })

  it('names the database the Worker is bound to, read from Cloudflare the way setup and deploy read it', async () => {
    const { world, lines, cloud } = fakeDeployment({ businessName: 'Corner Shop', cron: true })
    expect(await rehearse(world, base)).toBe(true)
    expect(lines).toContain('ok   database: backroom uses the database backroom-db, read from its live binding in Cloudflare, and it is marked as its own')
    expect(cloud.writes()).toEqual([])
  })

  it('fails, and refuses writes, when it cannot confirm which database the copy uses', async () => {
    const { world, requests, lines } = fakeDeployment({ businessName: 'Rehearsal Shop', cron: true, hiddenBinding: true })
    expect(await rehearse(world, { ...base, session: 'good-session', writes: true })).toBe(false)
    const output = lines.join('\n')
    expect(output).toContain('FAIL database: A Worker called backroom exists, but the scripts could not read which database it uses, and they never guess.')
    expect(output).toContain('FAIL writes: refused: the scripts could not confirm which database this copy uses')
    expect(requests.filter((request) => request.method !== 'GET')).toEqual([])
  })

  it('adds, edits and removes one shift on a rehearsal deployment, and says it left nothing', async () => {
    const { world, requests, lines, shifts } = fakeDeployment({ businessName: 'Rehearsal Shop', cron: true })
    expect(await rehearse(world, { ...base, session: 'good-session', writes: true })).toBe(true)
    expect(requests.filter((request) => request.method !== 'GET').map((request) => request.method)).toEqual(['POST', 'PUT', 'DELETE'])
    expect(shifts.size).toBe(0)
    const output = lines.join('\n')
    expect(output).toContain('ok   writes: added, edited and removed a shift on 2099-12-30')
    expect(output).toContain('- one shift on 2099-12-30: removed')
    expect(output).toContain('- the draft week holding it: kept, empty')
  })

  it('removes the shift when the edit fails, and fails the check', async () => {
    const { world, lines, shifts } = fakeDeployment({ businessName: 'Rehearsal Shop', cron: true, failEdit: true })
    expect(await rehearse(world, { ...base, session: 'good-session', writes: true })).toBe(false)
    expect(shifts.size).toBe(0)
    const output = lines.join('\n')
    expect(output).toContain('FAIL writes: the edit answered 500')
    expect(output).toContain('- one shift on 2099-12-30: removed')
  })

  it('names what it left behind and fails when the shift cannot be removed', async () => {
    const { world, lines, shifts } = fakeDeployment({ businessName: 'Rehearsal Shop', cron: true, failDelete: true })
    expect(await rehearse(world, { ...base, session: 'good-session', writes: true })).toBe(false)
    expect(shifts.size).toBe(1)
    const output = lines.join('\n')
    expect(output).toContain('- one shift on 2099-12-30: NOT removed (shift-1)')
    expect(output).toContain('left-behind')
  })

  it('fails --writes with a clear message when there is no session, instead of passing', async () => {
    const { world, requests, lines } = fakeDeployment({ businessName: 'Rehearsal Shop', cron: true })
    expect(await rehearse(world, { ...base, writes: true })).toBe(false)
    expect(requests.filter((request) => request.method !== 'GET')).toEqual([])
    expect(lines.join('\n')).toContain('FAIL writes: refused: --writes needs a signed-in owner. Set BACKROOM_SESSION')
    expect(lines.at(-1)).toContain('writes')
  })

  it('still prints what it made and fails when the network drops during the writes and the cleanup', async () => {
    const { world, lines, shifts } = fakeDeployment({ businessName: 'Rehearsal Shop', cron: true, dropAfterAdd: true })
    expect(await rehearse(world, { ...base, session: 'good-session', writes: true })).toBe(false)
    expect(shifts.size).toBe(1)
    const output = lines.join('\n')
    expect(output).toContain('What this rehearsal made:')
    expect(output).toContain('NOT removed (unknown: the cleanup failed (fetch failed))')
    expect(lines.at(-1)).toContain('left-behind')
  })

  it('asks for the actions to time while watching, an import among them', async () => {
    const { world, lines } = fakeDeployment({ businessName: 'Corner Shop', cron: true })
    await rehearse(world, { ...base, watchMinutes: 1 })
    expect(lines.join('\n')).toMatch(/Watching for 1 minutes\..*import a schedule file/)
  })

  it('fails on missing migrations, a missing cron, or a route over 10 ms', async () => {
    const { world, lines } = fakeDeployment({ businessName: 'Corner Shop', cron: false, migrations: 11, cpuMs: 12 })
    expect(await rehearse(world, base)).toBe(false)
    expect(lines.at(-1)).toContain('migrations')
    expect(lines.at(-1)).toContain('cron')
    expect(lines.at(-1)).toContain('cpu')
  })
})

describe('reading wrangler tail', () => {
  it('splits pretty-printed objects and keeps an unfinished one', () => {
    const first = JSON.stringify({ outcome: 'ok', event: { request: { url: `${ADDRESS}/api/health`, method: 'GET' } } }, null, 2)
    const { objects, rest } = splitJsonObjects(`Connected\n${first}\n{"outcome": "ok", "event": {"cr`)
    expect(objects).toHaveLength(1)
    expect(rest).toBe('{"outcome": "ok", "event": {"cr')
  })

  it('reads a request and a scheduled run, with CPU time when Cloudflare sends it', () => {
    expect(readTailItem({ outcome: 'ok', cpuTime: 3, wallTime: 9, event: { request: { url: `${ADDRESS}/api/tasks/today?x=1`, method: 'GET' }, response: { status: 200 } } })).toEqual({
      kind: 'request',
      method: 'GET',
      path: '/api/tasks/today',
      status: 200,
      outcome: 'ok',
      cpuMs: 3,
      wallMs: 9,
    })
    expect(readTailItem({ outcome: 'ok', event: { cron: '* * * * *', scheduledTime: 1 } })?.kind).toBe('scheduled')
  })

  it('names the verdict for each limit', () => {
    expect(verdict(7.9)).toContain('within')
    expect(verdict(9)).toContain('under the 10 ms limit')
    expect(verdict(11)).toContain('OVER')
    expect(verdict(null)).toContain('dashboard')
    expect(writesAllowed('Spring Rehearsal')).toBe(true)
    expect(writesAllowed('Corner Shop')).toBe(false)
  })
})
