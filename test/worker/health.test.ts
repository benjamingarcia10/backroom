import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

describe('GET /api/health', () => {
  it('reports zero migrations on a database that was never migrated', async () => {
    const response = await exports.default.fetch('https://backroom.test/api/health')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, migrations: 0 })
  })

  it('reports the applied migrations', async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
    const response = await exports.default.fetch('https://backroom.test/api/health')
    expect(await response.json()).toEqual({ ok: true, migrations: env.TEST_MIGRATIONS.length })
    expect(env.TEST_MIGRATIONS.length).toBeGreaterThanOrEqual(1)
  })
})

describe('unknown API paths', () => {
  it('answers with a JSON 404', async () => {
    const response = await exports.default.fetch('https://backroom.test/api/nope')
    expect(response.status).toBe(404)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(await response.json()).toMatchObject({ error: { code: 'not_found' } })
  })
})
