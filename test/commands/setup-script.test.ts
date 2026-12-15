import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buttonRepository, withRepositoryUrl } from '../../scripts/deploy-button.ts'
import { repoRoot, runNode, type RunResult } from '../../scripts/lib/run.ts'
import { deploymentName, setup, Stop, type SetupOptions, type SetupWorld } from '../../scripts/setup.ts'
import { deploymentFingerprint, rebindStatement } from '../../src/shared/fingerprint.ts'

const ok = (output = ''): RunResult => ({ code: 0, output })

interface Worker {
  secrets: Record<string, string>
  deploys: number
}

interface Account {
  loggedIn: boolean
  accounts?: Array<{ id: string; name: string }>
  databases: string[]
  /** Businesses in each database, read by `d1 execute`; a database missing here has no Backroom tables. */
  businesses?: Record<string, number>
  /** Each database's stored fingerprint: missing means no deployment table, null an empty one. */
  fingerprints?: Record<string, string | null>
  /** `wrangler secret bulk` fails, as it would if the network dropped. */
  bulkFails?: boolean
  /** The SQL each database was sent, in order. */
  executed?: Record<string, string[]>
  workers: Record<string, Worker>
  /** Stands in for what `wrangler secret list` prints when Cloudflare cannot answer. */
  secretList?: RunResult
  migrations?: RunResult
}

const WRITES = ['d1 create', 'd1 migrations', 'deploy', 'secret bulk']
const isWrite = (args: string[]) => WRITES.some((write) => args.join(' ').startsWith(write)) || (args[1] === 'execute' && !args.join(' ').includes('SELECT'))

interface Person {
  answers?: string[]
  /** What the person answers when setup names the account. */
  account?: string
  interactive?: boolean
  accountId?: string | null
}

/** A stand-in for one Cloudflare account, and the person at the terminal, that records what setup asked of them. */
function fakeWorld(account: Account, answersOrPerson: string[] | Person = []) {
  const person: Person = Array.isArray(answersOrPerson) ? { answers: answersOrPerson } : answersOrPerson
  const answers = [...(person.answers ?? [])]
  const questions: string[] = []
  const recorded: string[] = []
  const builtFor: string[] = []
  const calls: string[][] = []
  const lines: string[] = []
  const built: string[] = []
  let files: Record<string, Record<string, string>> = {}
  let keys = 0
  const named = (args: string[]) => args[args.indexOf('--name') + 1] ?? ''
  const world: SetupWorld = {
    async wrangler(args) {
      calls.push(args)
      const command = args.slice(0, 2).join(' ')
      if (command === 'whoami --json') {
        return account.loggedIn ? ok(JSON.stringify({ loggedIn: true, accounts: account.accounts ?? [{ id: 'acc-1', name: 'Example Shop' }] })) : { code: 1, output: '{"loggedIn": false}' }
      }
      if (command === 'd1 execute') {
        const name = args[2] ?? ''
        const sql = args[args.indexOf('--command') + 1] ?? ''
        ;(account.executed ??= {})[name] = [...(account.executed[name] ?? []), sql]
        if (sql.startsWith('SELECT fingerprint')) {
          if (!account.fingerprints || !(name in account.fingerprints)) return { code: 1, output: '✘ [ERROR] no such table: deployment: SQLITE_ERROR' }
          const stored = account.fingerprints[name]
          return ok(JSON.stringify([{ results: stored ? [{ fingerprint: stored }] : [], success: true }]))
        }
        if (sql.startsWith('INSERT INTO deployment')) (account.fingerprints ??= {})[name] = sql.match(/'([0-9a-f]{64})'/)?.[1] ?? null
        if (sql === 'DELETE FROM deployment') (account.fingerprints ??= {})[name] = null
        if (sql.startsWith('SELECT')) {
          const count = account.businesses?.[name]
          return count === undefined ? { code: 1, output: '✘ [ERROR] no such table: business: SQLITE_ERROR' } : ok(JSON.stringify([{ results: [{ businesses: count }], success: true }]))
        }
        return ok('Executed')
      }
      if (command === 'secret bulk') {
        if (account.bulkFails) return { code: 1, output: '✘ [ERROR] fetch failed' }
        const worker = account.workers[named(args)]
        if (!worker) return { code: 1, output: 'Worker not found' }
        Object.assign(worker.secrets, files[args[2] ?? ''])
        return ok('Finished processing secrets')
      }
      if (command === 'd1 list') return ok(JSON.stringify(account.databases.map((name) => ({ name, uuid: `id-${name}` }))))
      if (command === 'd1 create') {
        account.databases.push(args[2] ?? '')
        return ok('Created')
      }
      if (command === 'd1 migrations') {
        if (account.migrations) return account.migrations
        return account.databases.includes(args[3] ?? '') ? ok('Migrations applied') : { code: 1, output: `✘ [ERROR] Couldn't find a D1 DB named '${args[3]}'` }
      }
      if (command === 'secret list') {
        if (account.secretList) return account.secretList
        const worker = account.workers[named(args)]
        if (!worker) return { code: 1, output: `✘ [ERROR] Worker "${named(args)}" not found.\n\nIf this is a new Worker, run \`wrangler deploy\` first to create it.` }
        return ok(JSON.stringify(Object.keys(worker.secrets).map((name) => ({ name, type: 'secret_text' }))))
      }
      if (args[0] === 'deploy') {
        const name = named(args)
        const file = args.includes('--secrets-file') ? args[args.indexOf('--secrets-file') + 1] : undefined
        const worker = (account.workers[name] ??= { secrets: {}, deploys: 0 })
        Object.assign(worker.secrets, file ? files[file] : {})
        worker.deploys += 1
        return ok(`Uploaded ${name}\nDeployed ${name} triggers\n  https://${name}.shop-name.workers.dev\n  schedule: * * * * *`)
      }
      throw new Error(`Unexpected wrangler ${args.join(' ')}`)
    },
    build: async (name, database) => {
      built.push(name)
      builtFor.push(`${name} with ${database}`)
      return ok('built')
    },
    ask: async (question) => {
      questions.push(question)
      if (question.startsWith('Set up Backroom on this account?')) return person.account ?? 'y'
      const answer = answers.shift()
      if (answer === undefined) throw new Error(`Asked with no answer left: ${question}`)
      return answer
    },
    async writeSecretsFile(values) {
      const file = `secrets-${Object.keys(files).length}.json`
      files = { ...files, [file]: values }
      return { file, remove: async () => void delete files[file] }
    },
    builtConfig: async () => (built.length > 0 ? 'dist/backroom/wrangler.json' : null),
    randomKey: () => `random-${++keys}`,
    interactive: person.interactive ?? true,
    accountId: person.accountId ?? null,
    recordCopy: async (copy) => void recorded.push(`${copy.name} with ${copy.database}`),
    nodeMajor: 24,
    hasPackages: true,
    log: (line) => lines.push(line),
  }
  const writes = () => calls.filter(isWrite)
  return { world, calls, writes, lines, built, builtFor, questions, recorded, files: () => files, keysMade: () => keys }
}

const newAccount = (): Account => ({ loggedIn: true, databases: [], workers: {} })
const OWNER_ANSWERS = { 'owner-email': 'owner@example.com', 'google-client-id': 'client-id', 'google-client-secret': 'client-secret' }
const run = (name?: string, extra: Partial<SetupOptions> = {}): SetupOptions => ({ dryRun: false, yes: false, answers: OWNER_ANSWERS, ...(name ? { name } : {}), ...extra })

/** An account where a first setup under this name has already finished. */
async function deployed(name = 'backroom') {
  const account = newAccount()
  await setup(fakeWorld(account).world, run(name))
  return account
}

describe('the deployment name', () => {
  it('accepts what Cloudflare accepts for a Worker and refuses the rest', () => {
    for (const good of ['backroom', 'corner-shop', 'shop2', 'a'.repeat(63)]) expect(deploymentName(good)).toBe(good)
    for (const bad of ['', 'Corner-Shop', 'corner_shop', '-shop', 'shop-', 'corner shop', 'a'.repeat(64), 'shop.example']) expect(deploymentName(bad)).toBeNull()
  })
})

describe('npm run setup', () => {
  it('lists every step on a dry run, names the copy, and calls nothing', async () => {
    const { world, calls, lines } = fakeWorld(newAccount())
    expect(await setup(world, { ...run('corner-shop'), dryRun: true })).toBeNull()
    expect(calls).toEqual([])
    expect(lines.filter((line) => /^\n\d+\. /.test(line))).toHaveLength(13)
    const output = lines.join('\n')
    expect(output).toContain('wrangler d1 migrations apply corner-shop --remote --config')
    expect(output).toContain('wrangler deploy --name corner-shop')
  })

  it('runs as a command with --dry-run, exits 0, names every step and touches no Cloudflare', async () => {
    const result = await runNode(path.join(repoRoot, 'scripts', 'setup.ts'), ['--dry-run', '--name', 'rehearsal-copy'])
    expect(result.code, result.output).toBe(0)
    for (let step = 1; step <= 13; step += 1) expect(result.output).toContain(`\n${step}. `)
    expect(result.output).toContain('rehearsal-copy')
  })

  it('refuses a name Cloudflare would refuse, before doing anything', async () => {
    const result = await runNode(path.join(repoRoot, 'scripts', 'setup.ts'), ['--dry-run', '--name', 'Corner_Shop'])
    expect(result.code).toBe(1)
    expect(result.output).toContain('lowercase letters, numbers and dashes')
  })

  it('on a fresh account makes the database, asks once, makes each key once and deploys under the name', async () => {
    const account = newAccount()
    const { world, lines, built, files, keysMade } = fakeWorld(account, ['', 'not an email', 'owner@example.com', 'client-id', 'client-secret'])
    expect(await setup(world, run(undefined, { answers: {} }))).toBe('https://backroom.shop-name.workers.dev')
    expect(account.databases).toEqual(['backroom'])
    expect(built).toEqual(['backroom'])
    expect(account.workers.backroom).toEqual({
      deploys: 1,
      secrets: { OWNER_EMAIL: 'owner@example.com', GOOGLE_CLIENT_ID: 'client-id', GOOGLE_CLIENT_SECRET: 'client-secret', SESSION_KEY: 'random-1', TOKEN_KEY: 'random-2' },
    })
    expect(keysMade()).toBe(2)
    expect(files()).toEqual({})
    expect(lines).toContain('       https://backroom.shop-name.workers.dev/api/auth/google/callback')
  })

  it('run again on a working deployment, it asks before updating, makes no key and replaces no secret', async () => {
    const account = await deployed()
    const before = structuredClone(account.workers.backroom?.secrets)
    const second = fakeWorld(account, ['y'])
    await setup(second.world, run('backroom', { answers: {} }))
    expect(second.keysMade()).toBe(0)
    expect(account.workers.backroom?.secrets).toEqual(before)
    expect(account.workers.backroom?.deploys).toBe(2)
    expect(account.databases).toEqual(['backroom'])
    expect(second.calls.filter((args) => args[0] === 'deploy')).toEqual([['deploy', '--name', 'backroom']])
    expect(second.calls.filter((args) => args[1] === 'migrations')).toEqual([['d1', 'migrations', 'apply', 'backroom', '--remote', '--config', 'dist/backroom/wrangler.json']])
  })

  it('changes nothing when the owner does not confirm the update', async () => {
    const account = await deployed()
    const second = fakeWorld(account, ['n'])
    await expect(setup(second.world, run('backroom'))).rejects.toBeInstanceOf(Stop)
    expect(second.writes()).toEqual([])
    expect(account.workers.backroom?.deploys).toBe(1)
  })

  it('stops and changes nothing when Cloudflare cannot say which secrets are set', async () => {
    const account = await deployed()
    account.secretList = { code: 1, output: '✘ [ERROR] A request to the Cloudflare API failed.\nfetch failed: getaddrinfo ENOTFOUND api.cloudflare.com' }
    const second = fakeWorld(account, ['y'])
    await expect(setup(second.world, run('backroom', { yes: true }))).rejects.toBeInstanceOf(Stop)
    expect(second.keysMade()).toBe(0)
    expect(second.writes()).toEqual([])
    expect(second.built).toEqual([])
    expect(second.lines.at(-1)).toContain('Nothing was changed')
    expect(second.lines.at(-1)).toContain('internet connection')
  })

  it('stops when the list succeeds but cannot be read, rather than guessing', async () => {
    const account = await deployed()
    account.secretList = ok('something that is not JSON')
    const second = fakeWorld(account)
    await expect(setup(second.world, run('backroom', { yes: true }))).rejects.toBeInstanceOf(Stop)
    expect(second.keysMade()).toBe(0)
    expect(second.writes()).toEqual([])
  })

  it('makes the keys once when Cloudflare says the Worker does not exist, by its not found code too', async () => {
    const account = newAccount()
    account.secretList = { code: 1, output: 'X [ERROR] A request to the Cloudflare API failed. This Worker does not exist on your account. [code: 10007]' }
    const { world, keysMade } = fakeWorld(account)
    await setup(world, run('backroom'))
    expect(keysMade()).toBe(2)
    expect(account.workers.backroom?.secrets.SESSION_KEY).toBe('random-1')
    expect(account.workers.backroom?.secrets.TOKEN_KEY).toBe('random-2')
  })

  it('makes only the key the Worker is missing, and keeps the one it has', async () => {
    const account = await deployed()
    const worker = account.workers.backroom
    if (!worker) throw new Error('not deployed')
    delete worker.secrets.TOKEN_KEY
    const session = worker.secrets.SESSION_KEY
    const second = fakeWorld(account)
    await setup(second.world, run('backroom', { yes: true }))
    expect(second.keysMade()).toBe(1)
    expect(worker.secrets.SESSION_KEY).toBe(session)
    expect(worker.secrets.TOKEN_KEY).toBe('random-1')
  })

  it('under another name makes a separate copy and never touches the first', async () => {
    const account = await deployed('backroom')
    const first = structuredClone(account.workers.backroom)
    const second = fakeWorld(account)
    expect(await setup(second.world, run('rehearsal-copy'))).toBe('https://rehearsal-copy.shop-name.workers.dev')
    expect(account.databases).toEqual(['backroom', 'rehearsal-copy'])
    expect(account.workers.backroom).toEqual(first)
    expect(account.workers['rehearsal-copy']?.deploys).toBe(1)
    expect(second.built).toEqual(['rehearsal-copy'])
    expect(second.calls.every((args) => !args.includes('backroom'))).toBe(true)
  })

  it('stops without changing anything when the Worker exists, no database has its name, and none is chosen', async () => {
    const account = await deployed('backroom')
    account.databases = ['another-database']
    const second = fakeWorld(account, [''])
    await expect(setup(second.world, run('backroom', { yes: true }))).rejects.toBeInstanceOf(Stop)
    expect(second.writes()).toEqual([])
    expect(second.lines.at(-1)).toContain('No database was chosen')

    const chosenElsewhere = fakeWorld(account, ['another-database'])
    await expect(setup(chosenElsewhere.world, run('backroom', { yes: true }))).rejects.toBeInstanceOf(Stop)
    expect(chosenElsewhere.writes()).toEqual([])
    expect(chosenElsewhere.lines.at(-1)).toContain('has no Backroom tables')
  })

  it('says what to do when the new database cannot be found for its migrations, and deploys nothing', async () => {
    const account = newAccount()
    account.migrations = { code: 1, output: "✘ [ERROR] Couldn't find a D1 DB named 'backroom' (bound as 'backroom') in the API." }
    const { world, calls, lines } = fakeWorld(account)
    await expect(setup(world, run('backroom'))).rejects.toBeInstanceOf(Stop)
    expect(calls.some((args) => args[0] === 'deploy')).toBe(false)
    expect(lines.join('\n')).toContain('Wait a minute, then run npm run setup -- --name backroom again')
  })

  it('says what to do when a migration fails, and deploys nothing', async () => {
    const account = newAccount()
    account.migrations = { code: 1, output: '✘ [ERROR] Migration 0007_tasks.sql failed with the following errors: no such table' }
    const { world, calls, lines } = fakeWorld(account)
    await expect(setup(world, run('backroom'))).rejects.toBeInstanceOf(Stop)
    expect(calls.some((args) => args[0] === 'deploy')).toBe(false)
    expect(lines.join('\n')).toContain('Nothing was deployed')
    expect(lines.join('\n')).toContain('Migration 0007_tasks.sql failed')
  })

  it('stops with the command to run when nobody is signed in to Cloudflare', async () => {
    const account = { ...newAccount(), loggedIn: false }
    const { world, lines, calls } = fakeWorld(account)
    await expect(setup(world, run('backroom'))).rejects.toBeInstanceOf(Stop)
    expect(lines.at(-1)).toContain('npx wrangler login')
    expect(calls).toEqual([['whoami', '--json']])
  })

  it('names the Cloudflare account before changing anything, and stops when the person says no', async () => {
    const account = newAccount()
    const { world, lines, writes, calls } = fakeWorld(account, { account: 'n' })
    await expect(setup(world, run('backroom'))).rejects.toBeInstanceOf(Stop)
    expect(lines).toContain('   Cloudflare account: Example Shop (acc-1)')
    expect(writes()).toEqual([])
    expect(calls).toEqual([['whoami', '--json']])
  })

  it('stops when the sign-in reaches several accounts and none is chosen, and uses CLOUDFLARE_ACCOUNT_ID when set', async () => {
    const accounts = [
      { id: 'acc-1', name: 'Example Shop' },
      { id: 'acc-2', name: 'Example Bakery' },
    ]
    const unchosen = fakeWorld({ ...newAccount(), accounts })
    await expect(setup(unchosen.world, run('backroom'))).rejects.toBeInstanceOf(Stop)
    expect(unchosen.lines.at(-1)).toContain('Set CLOUDFLARE_ACCOUNT_ID')
    const chosen = fakeWorld({ ...newAccount(), accounts }, { accountId: 'acc-2' })
    await setup(chosen.world, run('backroom'))
    expect(chosen.lines).toContain('   Cloudflare account: Example Bakery (acc-2)')
  })

  it('asks before using a database that exists with no Worker of its name, defaults to no, and --yes does not answer for it', async () => {
    const account = { ...newAccount(), databases: ['backroom'], businesses: { backroom: 1 } }
    const declined = fakeWorld(account, [''])
    await expect(setup(declined.world, run('backroom', { yes: true }))).rejects.toBeInstanceOf(Stop)
    expect(declined.questions.some((question) => question.startsWith('Use the database called backroom'))).toBe(true)
    expect(declined.lines.join('\n')).toContain('It holds a business that was set up already.')
    expect(declined.writes()).toEqual([])
    expect(declined.keysMade()).toBe(0)

    const accepted = fakeWorld(account, ['yes'])
    await setup(accepted.world, run('backroom', { yes: true }))
    expect(account.workers.backroom?.deploys).toBe(1)
    expect(accepted.calls.some((args) => args[1] === 'create')).toBe(false)
  })

  it('stops without asking when nobody is at a terminal to say whether to use an existing database', async () => {
    const account = { ...newAccount(), databases: ['backroom'] }
    const { world, questions, writes, lines } = fakeWorld(account, { interactive: false })
    await expect(setup(world, run('backroom', { yes: true }))).rejects.toBeInstanceOf(Stop)
    expect(questions).toEqual([])
    expect(writes()).toEqual([])
    expect(lines.join('\n')).toContain('It holds no Backroom data.')
  })

  it('refuses a Worker of the same name that has none of Backroom\'s settings, even with --yes', async () => {
    const account = { ...newAccount(), databases: ['backroom'], workers: { backroom: { secrets: { API_TOKEN: 'x' }, deploys: 3 } } }
    const { world, writes, lines } = fakeWorld(account)
    await expect(setup(world, run('backroom', { yes: true }))).rejects.toBeInstanceOf(Stop)
    expect(writes()).toEqual([])
    expect(lines.at(-1)).toContain('it is some other app')
  })

  it('notes each copy it deploys, for npm run deploy to ask about', async () => {
    const { world, recorded } = fakeWorld(newAccount())
    await setup(world, run('corner-shop'))
    expect(recorded).toEqual(['corner-shop with corner-shop'])
  })

  it('binds the database to a new SESSION_KEY only after the copy\'s name is typed, when the Worker and database share a name', async () => {
    const account = await deployed('backroom')
    account.fingerprints = { backroom: 'a'.repeat(64) }
    const wrong = fakeWorld(account, ['', 'backroom-rehearsal'])
    await expect(setup(wrong.world, run('backroom', { newSessionKey: true, yes: true }))).rejects.toBeInstanceOf(Stop)
    expect(wrong.writes()).toEqual([])

    const unattended = fakeWorld(account, { interactive: false })
    await expect(setup(unattended.world, run('backroom', { newSessionKey: true, yes: true }))).rejects.toBeInstanceOf(Stop)
    expect(unattended.writes()).toEqual([])

    const typed = fakeWorld(account, ['', 'backroom'])
    await setup(typed.world, run('backroom', { newSessionKey: true }))
    expect(typed.lines).toEqual(expect.arrayContaining(['   Copy (Worker): backroom', '   Database: backroom', '   Cloudflare account: Example Shop (acc-1)']))
    expect(account.executed?.backroom?.at(-1)).toBe(rebindStatement(await deploymentFingerprint('random-1')))
    expect(account.fingerprints.backroom).toBe(await deploymentFingerprint('random-1'))
    expect(account.workers.backroom?.secrets.SESSION_KEY).toBe('random-1')
    expect(typed.files()).toEqual({})
    expect(typed.calls.some((args) => args[0] === 'deploy')).toBe(false)
  })

  it('re-binds a Deploy button copy whose database has another name, from the flag or the prompt', async () => {
    const button = (): Account => ({
      ...newAccount(),
      databases: ['backroom', 'shop-db'],
      fingerprints: { 'shop-db': 'b'.repeat(64), backroom: 'c'.repeat(64) },
      workers: { shop: { secrets: Object.fromEntries(['OWNER_EMAIL', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SESSION_KEY', 'TOKEN_KEY'].map((name) => [name, 'set'])), deploys: 1 } },
    })
    const flagged = button()
    const viaFlag = fakeWorld(flagged, ['shop'])
    await setup(viaFlag.world, run('shop', { newSessionKey: true, database: 'shop-db' }))
    expect(viaFlag.lines).toContain('   Database: shop-db')
    expect(flagged.fingerprints?.['shop-db']).toBe(await deploymentFingerprint('random-1'))
    expect(flagged.fingerprints?.backroom).toBe('c'.repeat(64))

    const asked = button()
    const viaPrompt = fakeWorld(asked, ['shop-db', 'shop'])
    await setup(viaPrompt.world, run('shop', { newSessionKey: true }))
    expect(viaPrompt.questions.some((question) => question.startsWith('The database shop uses'))).toBe(true)
    expect(asked.fingerprints?.['shop-db']).toBe(await deploymentFingerprint('random-1'))
    expect(asked.executed?.backroom ?? []).toEqual([])
  })

  it('stops before writing when the database has no deployment table', async () => {
    const account = await deployed('backroom')
    const { world, writes, lines, questions } = fakeWorld(account, [''])
    await expect(setup(world, run('backroom', { newSessionKey: true }))).rejects.toBeInstanceOf(Stop)
    expect(writes()).toEqual([])
    expect(questions.some((question) => question.startsWith('Type the name of the copy'))).toBe(false)
    expect(lines.at(-1)).toContain('has no deployment table')
  })

  it('stops before writing when the Worker does not have Backroom\'s secrets', async () => {
    const account = { ...newAccount(), databases: ['shop'], fingerprints: { shop: null }, workers: { shop: { secrets: { SESSION_KEY: 'x', API_TOKEN: 'y' }, deploys: 1 } } }
    const { world, writes, lines } = fakeWorld(account, ['', 'shop'])
    await expect(setup(world, run('shop', { newSessionKey: true }))).rejects.toBeInstanceOf(Stop)
    expect(writes()).toEqual([])
    expect(lines.at(-1)).toContain('is missing OWNER_EMAIL, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, TOKEN_KEY')
  })

  it('puts the database back when the Worker does not take the new key, so the copy keeps working', async () => {
    const account = await deployed('backroom')
    const before = 'd'.repeat(64)
    account.fingerprints = { backroom: before }
    account.bulkFails = true
    const { world, lines } = fakeWorld(account, ['', 'backroom'])
    await expect(setup(world, run('backroom', { newSessionKey: true }))).rejects.toBeInstanceOf(Stop)
    expect(account.fingerprints.backroom).toBe(before)
    expect(account.executed?.backroom?.at(-1)).toBe(rebindStatement(before))
    expect(lines.at(-1)).toContain('the database was put back as it was')
  })

  it('updates a Deploy button copy whose database has another name, without making or migrating a second database', async () => {
    const account: Account = {
      ...newAccount(),
      databases: ['shop-db'],
      businesses: { 'shop-db': 1 },
      workers: { shop: { secrets: Object.fromEntries(['OWNER_EMAIL', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SESSION_KEY', 'TOKEN_KEY'].map((name) => [name, 'set'])), deploys: 1 } },
    }
    const asked = fakeWorld(account, ['shop-db'])
    await setup(asked.world, run('shop', { yes: true }))
    expect(account.databases).toEqual(['shop-db'])
    expect(asked.builtFor).toEqual(['shop with shop-db'])
    expect(asked.calls.filter((args) => args[1] === 'migrations')).toEqual([['d1', 'migrations', 'apply', 'shop-db', '--remote', '--config', 'dist/backroom/wrangler.json']])
    expect(asked.calls.filter((args) => args[0] === 'deploy')).toEqual([['deploy', '--name', 'shop']])
    expect(asked.recorded).toEqual(['shop with shop-db'])
    expect(asked.keysMade()).toBe(0)

    const flagged = fakeWorld(account)
    await setup(flagged.world, run('shop', { yes: true, database: 'shop-db' }))
    expect(flagged.builtFor).toEqual(['shop with shop-db'])
    expect(account.databases).toEqual(['shop-db'])

    const unattended = fakeWorld(account, { interactive: false })
    await expect(setup(unattended.world, run('shop', { yes: true }))).rejects.toBeInstanceOf(Stop)
    expect(unattended.writes()).toEqual([])
    expect(unattended.lines.at(-1)).toContain('--database <its-database>')
  })

  it('deletes the temporary secrets file when interrupted with Ctrl+C', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'backroom-interrupt-'))
    try {
      const script = path.join(folder, 'interrupt.ts')
      await writeFile(
        script,
        [
          `import { realWorld } from ${JSON.stringify(pathToFileURL(path.join(repoRoot, 'scripts', 'setup.ts')).href)}`,
          `const { file } = await realWorld().writeSecretsFile({ SESSION_KEY: 'x' })`,
          'console.log(file)',
          `process.emit('SIGINT', 'SIGINT')`,
          'await new Promise((resolve) => setTimeout(resolve, 5_000))',
        ].join('\n'),
      )
      const result = await runNode(script, [])
      const file = result.output.trim().split(/\r?\n/)[0] ?? ''
      expect(file).toMatch(/secrets\.json$/)
      expect(result.code).toBe(130)
      expect(existsSync(file)).toBe(false)
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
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
