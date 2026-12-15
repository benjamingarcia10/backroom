import { exec, execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, describe, expect, it } from 'vitest'
import { FRESH_CLONE_PORT } from '../../scripts/lib/ports.ts'
import { repoRoot, runNode, spawnNode, stopTree, waitForHttp, wrangler } from '../../scripts/lib/run.ts'
import { configurationProblem, PUBLIC_KEYS } from '../../src/shared/keys.ts'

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

  it('makes its own random local keys and reaches the setup wizard, with npm ci, db:migrate:local and dev', async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'backroom-clone-'))
    await runFile('git', ['clone', '--quiet', '--no-hardlinks', repoRoot, folder])

    await run('npm ci --no-audit --no-fund', { cwd: folder })
    // What `npm run dev` runs first. The clone has no .dev.vars and the repository carries no key.
    const example = await readFile(path.join(folder, '.dev.vars.example'), 'utf8')
    expect(example).toMatch(/^SESSION_KEY=$/m)
    expect(example).toMatch(/^TOKEN_KEY=$/m)
    const made = await runNode(path.join(folder, 'scripts', 'dev-vars.ts'), [], { cwd: folder })
    expect(made.code, made.output).toBe(0)
    const vars = Object.fromEntries((await readFile(path.join(folder, '.dev.vars'), 'utf8')).split(/\r?\n/).flatMap((line) => (/^[A-Z_]+=/.test(line) ? [[line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]] : []))) as Record<string, string>
    expect(configurationProblem(vars)).toBeNull()
    expect(vars.SESSION_KEY).toMatch(/^[0-9a-f]{64}$/)
    expect(vars.SESSION_KEY).not.toBe(vars.TOKEN_KEY)
    expect(PUBLIC_KEYS).not.toContain(vars.SESSION_KEY)
    const tracked = await runFile('git', ['status', '--porcelain'], { cwd: folder })
    expect(tracked.stdout).toBe('')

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
      await page.getByRole('button', { name: 'Continue with Google' }).click()
      await page.getByRole('textbox', { name: 'Another email' }).fill(vars.OWNER_EMAIL ?? '')
      await page.getByRole('button', { name: 'Use this email' }).click()
      await page.waitForURL(`http://127.0.0.1:${PORT}/setup**`)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })
})
