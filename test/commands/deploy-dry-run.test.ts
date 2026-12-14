import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRoot, vite, wrangler } from '../../scripts/lib/run.ts'

describe('npm run build, then wrangler deploy --dry-run', () => {
  it('packages a Worker with the DB binding, the static assets and the cron', async () => {
    const build = await vite(['build'])
    expect(build.code, build.output).toBe(0)

    const dryRun = await wrangler(['deploy', '--dry-run'])
    expect(dryRun.code, dryRun.output).toBe(0)
    expect(dryRun.output).toMatch(/env\.DB \(backroom\)\s+D1 Database/)
    expect(dryRun.output).toMatch(/env\.ASSETS\s+Assets/)
    expect(dryRun.output).toMatch(/Read \d+ files from the assets directory/)

    // The dry run prints bindings but not triggers, so the cron is read from
    // the exact config file the dry run said it used.
    const used = dryRun.output.match(/Configuration being used: "(.+?)"/)?.[1]
    expect(used, dryRun.output).toBeDefined()
    const config = JSON.parse(await readFile(path.resolve(repoRoot, used ?? ''), 'utf8')) as {
      triggers?: { crons?: string[] }
      d1_databases?: Array<{ binding: string; database_id?: string }>
      assets?: { not_found_handling?: string; run_worker_first?: string[] }
    }
    expect(config.triggers?.crons).toEqual(['*/5 * * * *'])
    expect(config.assets).toMatchObject({
      not_found_handling: 'single-page-application',
      run_worker_first: ['/api/*'],
    })
    // The Deploy to Cloudflare button creates the database, so the config must not name one.
    expect(config.d1_databases).toEqual([expect.objectContaining({ binding: 'DB' })])
    expect(config.d1_databases?.[0]).not.toHaveProperty('database_id')
  })
})
