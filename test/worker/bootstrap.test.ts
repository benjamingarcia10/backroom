import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

describe('GET /api/bootstrap', () => {
  it('returns no business before setup and the stored one after', async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)

    const empty = await exports.default.fetch('https://backroom.test/api/bootstrap')
    expect(await empty.json()).toEqual({ business: null, viewer: null })

    await env.DB.prepare(
      `INSERT INTO business (id, name, time_zone, modules) VALUES (1, 'Test Shop', 'UTC', '["schedule","not_a_module"]')`,
    ).run()
    const filled = await exports.default.fetch('https://backroom.test/api/bootstrap')
    expect(await filled.json()).toMatchObject({
      business: { name: 'Test Shop', timeZone: 'UTC', weekStart: 1, modules: ['schedule'] },
    })
  })
})
