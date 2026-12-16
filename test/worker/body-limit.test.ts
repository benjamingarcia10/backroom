import { beforeAll, describe, expect, it } from 'vitest'
import { call, cookieFor, errorCode, migrate, seedBusiness } from './support.ts'

let manager: string | undefined

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  manager = await cookieFor('manager')
})

describe('a request body', () => {
  it('over the size cap is refused before any route reads it', async () => {
    for (const [path, body] of [
      ['/api/handbook', { title: 'Huge', body: 'x'.repeat(700_000) }],
      ['/api/announcements', { title: 'Huge', body: 'x'.repeat(700_000) }],
    ] as const) {
      const response = await call(path, { method: 'POST', cookie: manager, body })
      expect(response.status, path).toBe(413)
      expect(await errorCode(response), path).toBe('too_large')
    }
  })

  it('as long as the longest handbook page is accepted, even when every character is escaped', async () => {
    // JSON writes a control character as six bytes, the most any one character can take.
    const body = '\u0001'.repeat(100_000)
    expect(JSON.stringify({ title: 'x'.repeat(120), body }).length).toBeGreaterThan(600_000)
    const response = await call('/api/handbook', { method: 'POST', cookie: manager, body: { title: 'x'.repeat(120), body } })
    expect(response.status, await response.clone().text()).toBe(201)
  })
})
