import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { wrangler } from '../../scripts/lib/run.ts'

describe('npm run db:migrate:local on a fresh database', () => {
  let stateDir: string
  const migrate = () => wrangler(['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', stateDir])

  beforeAll(async () => {
    stateDir = await mkdtemp(path.join(tmpdir(), 'backroom-migrate-'))
  })

  afterAll(async () => {
    await rm(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })

  it('applies every migration the first time', async () => {
    const first = await migrate()
    expect(first.code, first.output).toBe(0)
    expect(first.output).toContain('0001_core.sql')
    expect(first.output).toContain('0002_identity.sql')
    expect(first.output).not.toContain('No migrations to apply')
  })

  it('applies nothing the second time and still exits 0', async () => {
    const second = await migrate()
    expect(second.code, second.output).toBe(0)
    expect(second.output).toContain('No migrations to apply')
  })
})
