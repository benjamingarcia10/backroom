import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DATABASE_CLAIMED, DATABASE_CLAIMED_MESSAGE, deploymentFingerprint, rebindStatement } from '../../src/shared/fingerprint.ts'
import { MIN_KEY_LENGTH, NOT_CONFIGURED, notConfiguredMessage, PUBLIC_KEYS } from '../../src/shared/keys.ts'
import { api } from '../../src/worker/api.ts'
import { runCronJobs } from '../../src/worker/cron.ts'
import { ownsDatabase } from '../../src/worker/deployment.ts'
import { countingEnv } from './calendar-support.ts'
import { addPerson, call, cookieFor, migrate, seedBusiness, useApp } from './support.ts'

/** A key no other test or copy has: made here, never written down. */
const newKey = () => `${crypto.randomUUID()}${crypto.randomUUID()}`
const copy = () => ({ DB: env.DB, SESSION_KEY: newKey(), TOKEN_KEY: newKey() })

/** A second copy bound to this database by mistake: its own keys, the same DB. */
const stranger = { ...env, ...copy() }
const asStranger = () => useApp({ fetch: (request) => api.fetch(request, stranger) })

/** Everything the cron could touch, read back whole. */
async function snapshot() {
  const tables = ['calendar_account', 'sync_outbox', 'session', 'deployment', 'audit_event', 'checklist_run', 'task', 'trade']
  const rows = await env.DB.batch(tables.map((table) => env.DB.prepare(`SELECT * FROM ${table} ORDER BY rowid`)))
  return Object.fromEntries(tables.map((table, index) => [table, rows[index]?.results]))
}

let staff = ''

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  staff = await addPerson('rowan.ash@example.com', 'staff')
})

beforeEach(async () => {
  await env.DB.prepare(rebindStatement(await deploymentFingerprint(env.SESSION_KEY))).run()
})

afterEach(() => useApp(null))

describe('the deployment fingerprint', () => {
  it('is claimed by the first of two Workers asking at once, and only one fingerprint is stored', async () => {
    await env.DB.prepare('DELETE FROM deployment').run()
    const first = copy()
    const second = copy()
    const owned = await Promise.all([ownsDatabase(first), ownsDatabase(second)])
    expect(owned.filter(Boolean)).toHaveLength(1)
    const rows = await env.DB.prepare('SELECT fingerprint FROM deployment').all<{ fingerprint: string }>()
    const winner = owned[0] ? first : second
    expect(rows.results).toEqual([{ fingerprint: await deploymentFingerprint(winner.SESSION_KEY) }])
    expect(rows.results[0]?.fingerprint).not.toContain(winner.SESSION_KEY)
  })

  it('lets the Worker whose key made the fingerprint serve as usual', async () => {
    expect((await call('/api/health')).status).toBe(200)
    expect((await call('/api/bootstrap', { cookie: await cookieFor('owner') })).status).toBe(200)
  })

  it('refuses every API request from a Worker with another key, saying nothing about the data', async () => {
    const owner = await cookieFor('owner')
    asStranger()
    for (const [path, method] of [
      ['/api/health', 'GET'],
      ['/api/bootstrap', 'GET'],
      ['/api/people', 'GET'],
      ['/api/auth/google/start', 'GET'],
      ['/api/setup', 'POST'],
    ] as const) {
      const response = await call(path, { method, cookie: owner, ...(method === 'POST' ? { body: {} } : {}) })
      expect(response.status, path).toBe(409)
      expect(await response.json()).toEqual({ error: { code: DATABASE_CLAIMED, message: DATABASE_CLAIMED_MESSAGE } })
      expect(DATABASE_CLAIMED_MESSAGE).not.toMatch(/another/i)
    }
  })

  it('runs no part of the scheduled job for a Worker with another key, and writes no row', async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO calendar_account (id, email, refresh_token) VALUES (1, 'calendars@example.com', 'sealed-by-the-owner') ON CONFLICT (id) DO UPDATE SET state = 'connected'"),
      env.DB.prepare("INSERT INTO session (id, person_id, expires_at) VALUES ('expired-session', ?1, '2020-01-01T00:00:00.000Z') ON CONFLICT (id) DO NOTHING").bind(staff),
      env.DB.prepare("INSERT INTO sync_outbox (kind, subject_id) VALUES ('person', ?1)").bind(staff),
    ])
    const before = await snapshot()
    const fifthMinute = new Date(Date.UTC(2031, 5, 2, 14, 5))
    await runCronJobs(stranger, fifthMinute)
    expect(await snapshot()).toEqual(before)
    expect(before.calendar_account).toMatchObject([{ state: 'connected' }])

    // The same tick from the owner does change things, so the test can see a write.
    await runCronJobs(env, fifthMinute)
    expect((await env.DB.prepare("SELECT count(*) AS n FROM session WHERE id = 'expired-session'").first('n'))).toBe(0)
  })

  it('moves to a new key only through the re-bind statement, and serves that key at once', async () => {
    const next = copy()
    expect(await ownsDatabase(next)).toBe(false)
    await env.DB.prepare(rebindStatement(await deploymentFingerprint(next.SESSION_KEY))).run()
    expect(await ownsDatabase(next)).toBe(true)
    expect(await env.DB.prepare('SELECT fingerprint FROM deployment').all()).toMatchObject({ results: [{ fingerprint: await deploymentFingerprint(next.SESSION_KEY) }] })
    expect(() => rebindStatement("x'); DROP TABLE person; --")).toThrow()
  })

  it('serves nothing and runs no scheduled job while either key is missing, short or a public example value, and names the secret', async () => {
    await env.DB.prepare('DELETE FROM deployment').run()
    await env.DB.prepare("INSERT INTO session (id, person_id, expires_at) VALUES ('unkeyed-expired', ?1, '2020-01-01T00:00:00.000Z') ON CONFLICT (id) DO NOTHING").bind(staff).run()
    const before = await snapshot()
    const short = 'x'.repeat(MIN_KEY_LENGTH - 1)
    const cases = (['SESSION_KEY', 'TOKEN_KEY'] as const).flatMap((secret) => [
      { secret, value: '', problem: 'missing' as const },
      { secret, value: short, problem: 'short' as const },
      ...PUBLIC_KEYS.map((value) => ({ secret, value, problem: 'placeholder' as const })),
    ])
    expect(PUBLIC_KEYS).toEqual(expect.arrayContaining(['local-session-key-change-me', 'local-token-key-change-me']))
    for (const { secret, value, problem } of cases) {
      const unkeyed = { ...env, [secret]: value }
      useApp({ fetch: (request) => api.fetch(request, unkeyed) })
      for (const path of ['/api/health', '/api/bootstrap', '/api/auth/google/start']) {
        const response = await call(path)
        expect(response.status, `${secret} ${problem} ${path}`).toBe(503)
        const body = await response.json<{ error: { code: string; message: string } }>()
        expect(body).toEqual({ error: { code: NOT_CONFIGURED, message: notConfiguredMessage({ secret, problem }) } })
        expect(body.error.message).toContain(secret)
      }
      await runCronJobs(unkeyed, new Date(Date.UTC(2031, 5, 2, 14, 5)))
    }
    expect(await snapshot()).toEqual(before)
    expect(before.deployment).toEqual([])
  })

  it('serves with two keys of exactly the shortest length allowed', async () => {
    await env.DB.prepare('DELETE FROM deployment').run()
    const least = { ...env, SESSION_KEY: newKey().slice(0, MIN_KEY_LENGTH), TOKEN_KEY: newKey().slice(0, MIN_KEY_LENGTH) }
    useApp({ fetch: (request) => api.fetch(request, least) })
    expect((await call('/api/health')).status).toBe(200)
  })

  it('sends a refused browser page, such as a Google callback, to the app instead of showing the refusal as JSON', async () => {
    asStranger()
    for (const path of ['/api/auth/google/callback?code=x&state=y', '/api/calendar/callback?code=x&state=y']) {
      const response = await call(path, { headers: { accept: 'text/html,application/xhtml+xml', 'sec-fetch-mode': 'navigate' } })
      expect(response.status, path).toBe(302)
      expect(response.headers.get('location')).toBe('/')
    }
    const fetched = await call('/api/bootstrap', { headers: { accept: 'application/json' } })
    expect(fetched.status).toBe(409)
  })

  it('reads the database once per isolate for a key, and never again', async () => {
    const counted = countingEnv()
    const isolate = { ...counted.env, SESSION_KEY: newKey() }
    await env.DB.prepare(rebindStatement(await deploymentFingerprint(isolate.SESSION_KEY))).run()
    expect(await ownsDatabase(isolate)).toBe(true)
    expect(counted.roundTrips()).toBe(1)
    for (let request = 0; request < 5; request += 1) expect(await ownsDatabase(isolate)).toBe(true)
    expect(counted.roundTrips()).toBe(1)
  })
})
