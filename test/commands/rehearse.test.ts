import { describe, expect, it } from 'vitest'
import { readTailItem, rehearse, splitJsonObjects, verdict, writesAllowed, type RehearseWorld, type TailEvent } from '../../scripts/rehearse.ts'

const ADDRESS = 'https://backroom.shop-name.workers.dev'

/** A deployed Backroom that answers like the real one, with a tail that reports a CPU time for each request. */
function fakeDeployment(options: { businessName: string; cpuMs?: number; cron?: boolean; migrations?: number }) {
  const requests: Array<{ method: string; path: string }> = []
  const events: TailEvent[] = []
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const world: RehearseWorld = {
    async fetch(url, init) {
      const parsed = new URL(url)
      const method = init?.method ?? 'GET'
      requests.push({ method, path: parsed.pathname })
      events.push({ kind: 'request', method, path: parsed.pathname, status: 200, outcome: 'ok', cpuMs: options.cpuMs ?? 2.5, wallMs: 20 })
      const signedIn = (init?.headers as Record<string, string> | undefined)?.cookie?.includes('good-session')
      switch (parsed.pathname) {
        case '/api/health':
          return json({ ok: true, migrations: options.migrations ?? 12 })
        case '/api/bootstrap':
          return json({ setup: true, businessName: options.businessName, viewer: signedIn ? { personId: 'per-owner' } : null })
        case '/api/auth/google/start':
          return new Response(null, { status: 302, headers: { location: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x' } })
        case '/api/workplace':
          return json({ locations: [{ id: 'loc-1' }] })
        case '/api/log/fields':
          return json({ fields: [{ id: 'field-1', kind: 'number' }] })
        case '/api/schedule/shifts':
          return json({ shift: { id: 'shift-1', version: 1 } }, 201)
        default:
          return json({})
      }
    },
    async startTail() {
      if (options.cron) events.push({ kind: 'scheduled', method: null, path: null, status: null, outcome: 'ok', cpuMs: 4, wallMs: 300 })
      return { events, stop: async () => undefined }
    },
    wait: async () => undefined,
    localMigrations: async () => 12,
    log: (line) => lines.push(line),
  }
  const lines: string[] = []
  return { world, requests, lines }
}

const base = { url: ADDRESS, session: null, writes: false, watchMinutes: 0, waitForCron: true }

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

  it('adds, edits and removes one shift on a rehearsal deployment', async () => {
    const { world, requests } = fakeDeployment({ businessName: 'Rehearsal Shop', cron: true })
    expect(await rehearse(world, { ...base, session: 'good-session', writes: true })).toBe(true)
    expect(requests.filter((request) => request.method !== 'GET').map((request) => request.method)).toEqual(['POST', 'PUT', 'DELETE'])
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
