import { env } from 'cloudflare:workers'
import { vi } from 'vitest'
import { CALENDAR_SCOPES, createFakeGoogleApp, type FakeCalendar, type FakeEvent } from '../../scripts/fake-google-app.ts'
import { seal } from '../../src/worker/calendar/crypto.ts'
import { drainOutbox, eventIdFor, type DrainResult } from '../../src/worker/calendar/outbox.ts'

export type FakeGoogle = ReturnType<typeof createFakeGoogleApp>

/** The business's Google account in these tests. */
export const ACCOUNT = 'shop-calendars@example.com'
export const REFRESH_TOKEN = 'fake-refresh-for-tests'

/** Puts a fake Google, fresh unless one is given, in place of every `fetch`, the Worker's included. */
export function useFakeGoogle(fake: FakeGoogle = createFakeGoogleApp()): FakeGoogle {
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => fake.fetch(new Request(input, init)))
  return fake
}

/** Connects the account without the browser flow: a grant at the fake, and its sealed refresh token in D1. */
export async function connectDirectly(fake: FakeGoogle, email = ACCOUNT): Promise<void> {
  fake.state.grants[REFRESH_TOKEN] = {
    email,
    clientId: env.GOOGLE_CLIENT_ID,
    scopes: ['openid', 'email', ...CALENDAR_SCOPES],
    revoked: false,
  }
  await env.DB.prepare(
    `INSERT INTO calendar_account (id, email, refresh_token) VALUES (1, ?1, ?2)
     ON CONFLICT (id) DO UPDATE SET email = ?1, refresh_token = ?2, access_token = NULL, access_expires_at = NULL, state = 'connected'`,
  )
    .bind(email, await seal(env.TOKEN_KEY, 'refresh', REFRESH_TOKEN))
    .run()
}

export async function outboxCount(): Promise<number> {
  return (await env.DB.prepare('SELECT count(*) AS n FROM sync_outbox').first<{ n: number }>())?.n ?? 0
}

/**
 * Runs the outbox until a run finds nothing to take and no other run holds a
 * row. A request's own run may be sending rows in the background, so this
 * waits for it to finish too.
 */
export async function settle(now?: Date): Promise<DrainResult[]> {
  const runs: DrainResult[] = []
  for (let round = 0; round < 30; round += 1) {
    const run = await drainOutbox(env, now ? { now } : {})
    runs.push(run)
    const held = await env.DB.prepare('SELECT count(*) AS n FROM sync_outbox WHERE claim IS NOT NULL').first<{ n: number }>()
    if (run.rows === 0 && !held?.n) return runs
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('The outbox did not settle')
}

/** The calendar shared with this address, or made for the account's own owner. */
export function calendarOf(fake: FakeGoogle, email: string): FakeCalendar | undefined {
  return Object.values(fake.state.calendars).find(
    (calendar) => calendar.acl[`user:${email}`] !== undefined || (email === calendar.owner && calendar.summary.includes(email.split('@')[0] ?? '')),
  )
}

/** The events a person can see: the live ones in the calendar shared with them. */
export function eventsOf(fake: FakeGoogle, email: string): FakeEvent[] {
  const calendar = calendarOf(fake, email)
  return calendar ? Object.values(calendar.events).filter((event) => event.status === 'confirmed') : []
}

export function eventOf(fake: FakeGoogle, email: string, shiftId: string): FakeEvent | undefined {
  return eventsOf(fake, email).find((event) => event.id === eventIdFor(shiftId))
}

/** Requests the Worker sent to Google's Calendar API and token endpoint. */
export const googleCalls = (fake: FakeGoogle) => fake.state.requests.filter((request) => request.path.startsWith('/calendar/') || request.path === '/token').length
