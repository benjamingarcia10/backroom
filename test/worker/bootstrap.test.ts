import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { call, cookieFor, migrate } from './support.ts'

describe('GET /api/bootstrap', () => {
  it('returns no business before setup and the stored one after, without module ids it does not know', async () => {
    await migrate()
    expect(await (await call('/api/bootstrap')).json()).toEqual({
      setup: false,
      businessName: null,
      viewer: null,
      business: null,
      device: null,
      version: expect.any(String),
    })

    await env.DB.prepare(
      `INSERT INTO business (id, name, time_zone, modules) VALUES (1, 'Test Shop', 'UTC', '["schedule","not_a_module"]')`,
    ).run()
    const filled = await call('/api/bootstrap', { cookie: await cookieFor('staff') })
    expect(await filled.json()).toMatchObject({
      setup: true,
      businessName: 'Test Shop',
      viewer: { role: 'staff' },
      business: { name: 'Test Shop', timeZone: 'UTC', weekStart: 1, modules: ['schedule'] },
    })
  })
})
