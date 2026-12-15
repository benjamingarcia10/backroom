import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { call, migrate, seedBusiness } from './support.ts'

async function manifest() {
  const response = await call('/api/manifest')
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('application/manifest+json')
  return (await response.json()) as { name: string; short_name: string; display: string; start_url: string; scope: string; icons: unknown[] }
}

describe('the web app manifest', () => {
  it('carries the product name before setup, and the business name after', async () => {
    await migrate()
    expect((await manifest()).name).toBe('Backroom')

    await seedBusiness()
    await env.DB.prepare("UPDATE business SET name = 'Corner Bakery'").run()
    const named = await manifest()
    expect(named).toMatchObject({ name: 'Corner Bakery', short_name: 'Corner Bakery', display: 'standalone', start_url: '/', scope: '/' })
    expect(named.icons.length).toBeGreaterThan(0)
  })
})
