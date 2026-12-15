import { exec, execFile } from 'node:child_process'
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, describe, expect, it } from 'vitest'
import { FRESH_CLONE_PORT } from '../../scripts/lib/ports.ts'
import { repoRoot, spawnNode, stopTree, waitForHttp, wrangler } from '../../scripts/lib/run.ts'

const run = promisify(exec)
const runFile = promisify(execFile)
const PORT = FRESH_CLONE_PORT

// CI already runs on a fresh clone, and installing a second copy there would only repeat it.
describe.skipIf(Boolean(process.env.CI))('a fresh clone of the last commit', () => {
  let folder: string | undefined
  let server: ReturnType<typeof spawnNode> | undefined

  afterAll(async () => {
    if (server) await stopTree(server)
    if (folder) await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
  })

  it('reaches the sign-in page of a deployment nobody has set up, with npm ci, .dev.vars, db:migrate:local and dev', async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'backroom-clone-'))
    await runFile('git', ['clone', '--quiet', '--no-hardlinks', repoRoot, folder])

    await run('npm ci --no-audit --no-fund', { cwd: folder })
    // The documented first step for a local copy; without a SESSION_KEY the Worker serves nothing.
    await copyFile(path.join(folder, '.dev.vars.example'), path.join(folder, '.dev.vars'))

    const migrate = await wrangler(['d1', 'migrations', 'apply', 'DB', '--local'], { cwd: folder })
    expect(migrate.code, migrate.output).toBe(0)

    const viteBin = path.join(folder, 'node_modules', 'vite', 'bin', 'vite.js')
    server = spawnNode(viteBin, ['--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: folder })
    await waitForHttp(`http://127.0.0.1:${PORT}/api/health`, 90_000)

    const health = await fetch(`http://127.0.0.1:${PORT}/api/health`)
    const migrations = (await readdir(path.join(folder, 'migrations'))).filter((file) => file.endsWith('.sql')).length
    expect(migrations).toBeGreaterThan(0)
    expect(await health.json()).toEqual({ ok: true, migrations })

    const { chromium } = await import('@playwright/test')
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage()
      const errors: string[] = []
      page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
      page.on('pageerror', (error) => errors.push(String(error)))
      await page.goto(`http://127.0.0.1:${PORT}/`)
      await page.getByRole('heading', { level: 1, name: 'Backroom' }).waitFor()
      await page.getByRole('button', { name: 'Continue with Google' }).waitFor()
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })
})
