import { beforeAll, describe, expect, it } from 'vitest'
import { call, cookieFor, migrate, seedBusiness } from './support.ts'

const EXPECTED = {
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
}

function expectSecurityHeaders(response: Response, label: string) {
  for (const [name, value] of Object.entries(EXPECTED)) expect(response.headers.get(name), `${label}: ${name}`).toBe(value)
}

beforeAll(async () => {
  await migrate()
  await seedBusiness()
})

describe('every API answer', () => {
  it('carries the security headers on a public route', async () => {
    const response = await call('/api/health')
    expect(response.status).toBe(200)
    expectSecurityHeaders(response, 'health')
  })

  it('carries them on refusals', async () => {
    const signedOut = await call('/api/people')
    expect(signedOut.status).toBe(401)
    expectSecurityHeaders(signedOut, 'signed out')

    const staff = await cookieFor('staff')
    const forbidden = await call('/api/people', { method: 'POST', cookie: staff, body: {} })
    expect(forbidden.status).toBe(403)
    expectSecurityHeaders(forbidden, 'forbidden')

    const missing = await call('/api/nope')
    expect(missing.status).toBe(404)
    expectSecurityHeaders(missing, 'not found')
  })

  it('carries them on the sign-in redirect', async () => {
    const response = await call('/api/auth/google/start')
    expect(response.status).toBe(302)
    expectSecurityHeaders(response, 'sign-in redirect')
  })
})
