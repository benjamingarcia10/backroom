import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buttonRepository, withRepositoryUrl } from '../../scripts/deploy-button.ts'
import { repoRoot, runNode, type RunResult } from '../../scripts/lib/run.ts'
import { setup, Stop, type SetupWorld } from '../../scripts/setup.ts'

const ok = (output = ''): RunResult => ({ code: 0, output })

interface Account {
  loggedIn: boolean
  databases: string[]
  secrets: string[]
  deploys: Array<{ args: string[]; secrets: Record<string, string> | null }>
}

/** A stand-in for Cloudflare that records what setup asked of it. */
function fakeWorld(account: Account, answers: string[] = []) {
  const calls: string[][] = []
  const lines: string[] = []
  let files: Record<string, Record<string, string>> = {}
  let keys = 0
  const world: SetupWorld = {
    async wrangler(args) {
      calls.push(args)
      const command = args.slice(0, 2).join(' ')
      if (command === 'whoami') return account.loggedIn ? ok('You are logged in with an API Token') : { code: 1, output: 'You are not authenticated.' }
      if (command === 'd1 list') return ok(JSON.stringify(account.databases.map((name) => ({ name, uuid: `id-${name}` }))))
      if (command === 'd1 create') {
        account.databases.push(args[2] ?? '')
        return ok('Created')
      }
      if (command === 'd1 migrations') return ok('Migrations applied')
      if (command === 'secret list') return account.deploys.length === 0 ? { code: 1, output: 'Worker not found' } : ok(JSON.stringify(account.secrets.map((name) => ({ name, type: 'secret_text' }))))
      if (args[0] === 'deploy') {
        const file = args[args.indexOf('--secrets-file') + 1]
        const secrets = args.includes('--secrets-file') && file ? (files[file] ?? null) : null
        account.deploys.push({ args, secrets })
        account.secrets.push(...Object.keys(secrets ?? {}))
        return ok('Uploaded backroom\nDeployed backroom triggers\n  https://backroom.shop-name.workers.dev\n  schedule: * * * * *')
      }
      throw new Error(`Unexpected wrangler ${args.join(' ')}`)
    },
    build: async () => ok('built'),
    ask: async (question) => {
      const answer = answers.shift()
      if (answer === undefined) throw new Error(`Asked with no answer left: ${question}`)
      return answer
    },
    async writeSecretsFile(values) {
      const file = `secrets-${Object.keys(files).length}.json`
      files = { ...files, [file]: values }
      return { file, remove: async () => void delete files[file] }
    },
    randomKey: () => `random-${++keys}`,
    nodeMajor: 24,
    hasPackages: true,
    log: (line) => lines.push(line),
  }
  return { world, calls, lines, files: () => files }
}

const newAccount = (): Account => ({ loggedIn: true, databases: [], secrets: [], deploys: [] })

describe('npm run setup', () => {
  it('lists every step on a dry run and calls nothing', async () => {
    const { world, calls, lines } = fakeWorld(newAccount())
    expect(await setup(world, { dryRun: true, answers: {} })).toBeNull()
    expect(calls).toEqual([])
    const steps = lines.filter((line) => /^\n\d+\. /.test(line))
    expect(steps).toHaveLength(11)
    expect(lines.join('\n')).toContain('wrangler d1 migrations apply backroom --remote')
  })

  it('runs as a command with --dry-run, exits 0 and names every step', async () => {
    const run = await runNode(path.join(repoRoot, 'scripts', 'setup.ts'), ['--dry-run'])
    expect(run.code, run.output).toBe(0)
    for (let step = 1; step <= 11; step += 1) expect(run.output).toContain(`\n${step}. `)
  })

  it('creates the database, asks once for what only the owner knows, makes the keys and deploys with them', async () => {
    const account = newAccount()
    const { world, lines, files } = fakeWorld(account, ['not an email', 'owner@example.com', 'client-id', 'client-secret'])
    const address = await setup(world, { dryRun: false, answers: {} })
    expect(address).toBe('https://backroom.shop-name.workers.dev')
    expect(account.databases).toEqual(['backroom'])
    expect(account.deploys).toHaveLength(1)
    expect(account.deploys[0]?.secrets).toEqual({
      OWNER_EMAIL: 'owner@example.com',
      GOOGLE_CLIENT_ID: 'client-id',
      GOOGLE_CLIENT_SECRET: 'client-secret',
      SESSION_KEY: 'random-1',
      TOKEN_KEY: 'random-2',
    })
    expect(files()).toEqual({})
    expect(lines).toContain('       https://backroom.shop-name.workers.dev/api/auth/google/callback')
  })

  it('is safe to run twice: it reuses the database and keeps every secret already set', async () => {
    const account = newAccount()
    await setup(fakeWorld(account, ['owner@example.com', 'id', 'secret']).world, { dryRun: false, answers: {} })
    const second = fakeWorld(account)
    await setup(second.world, { dryRun: false, answers: {} })
    expect(second.calls.filter((args) => args[1] === 'create')).toEqual([])
    expect(account.databases).toEqual(['backroom'])
    expect(account.deploys[1]?.args).toEqual(['deploy'])
  })

  it('takes answers from flags without asking', async () => {
    const account = newAccount()
    const { world } = fakeWorld(account)
    await setup(world, { dryRun: false, answers: { 'owner-email': 'owner@example.com', 'google-client-id': 'id', 'google-client-secret': 'secret' } })
    expect(account.deploys[0]?.secrets?.OWNER_EMAIL).toBe('owner@example.com')
  })

  it('stops with the command to run when nobody is signed in to Cloudflare', async () => {
    const account = { ...newAccount(), loggedIn: false }
    const { world, lines, calls } = fakeWorld(account)
    await expect(setup(world, { dryRun: false, answers: {} })).rejects.toBeInstanceOf(Stop)
    expect(lines.at(-1)).toContain('npx wrangler login')
    expect(calls).toEqual([['whoami']])
  })
})

describe('npm run deploy-button', () => {
  it('points the README button at a repository, and the README holds the only placeholder', async () => {
    const readme = await readFile(path.join(repoRoot, 'README.md'), 'utf8')
    expect(buttonRepository(readme)).toBe('https://github.com/OWNER/backroom')
    const pointed = withRepositoryUrl(readme, 'https://github.com/example-shop/backroom.git')
    expect(buttonRepository(pointed)).toBe('https://github.com/example-shop/backroom')
    expect(() => withRepositoryUrl(readme, 'not a url')).toThrow(/GitHub repository/)
  })
})
