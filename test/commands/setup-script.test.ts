import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buttonRepository, withRepositoryUrl } from '../../scripts/deploy-button.ts'
import { copyBindings, parseRepoConfig, type RepoConfig } from '../../scripts/lib/copy.ts'
import { repoRoot, runNode } from '../../scripts/lib/run.ts'
import { deploymentName, setup, Stop, type SetupOptions, type SetupWorld } from '../../scripts/setup.ts'
import { deploymentFingerprint } from '../../src/shared/fingerprint.ts'
import { fakeCloudflare, keyNumbered, matches, UPSTREAM, type FakeCloudflare } from './fake-cloudflare.ts'

interface Person {
  answers?: string[]
  /** What the person answers when setup names the account. */
  account?: string
  interactive?: boolean
  accountId?: string | null
  /** wrangler.jsonc in the folder setup runs from. */
  config?: RepoConfig
  env?: Record<string, string>
}

/** The person at the terminal and their clone, in front of one Cloudflare account, recording what setup asked and said. */
function fakeWorld(cloud: FakeCloudflare, answersOrPerson: string[] | Person = []) {
  const person: Person = Array.isArray(answersOrPerson) ? { answers: answersOrPerson } : answersOrPerson
  const answers = [...(person.answers ?? [])]
  const questions: string[] = []
  const recorded: string[] = []
  const lines: string[] = []
  let pressed = false
  let builds = 0
  const world: SetupWorld = {
    wrangler: cloud.wrangler,
    build: (env) => {
      builds += 1
      return cloud.build(env)
    },
    builtConfig: async () => (builds > 0 ? 'dist/backroom/wrangler.json' : null),
    configured: async () => person.config ?? UPSTREAM,
    ask: async (question) => {
      questions.push(question)
      if (question.startsWith('Set up Backroom on this account?')) return person.account ?? 'y'
      const answer = answers.shift()
      if (answer === undefined) throw new Error(`Asked with no answer left: ${question}`)
      return answer
    },
    writeSecretsFile: cloud.writeSecretsFile,
    randomKey: cloud.randomKey,
    holdInterrupt: () => ({ interrupted: () => pressed, release: () => undefined }),
    interactive: person.interactive ?? true,
    accountId: person.accountId ?? null,
    env: person.env ?? {},
    recordCopy: async (name) => void recorded.push(name),
    nodeMajor: 24,
    hasPackages: true,
    log: (line) => lines.push(line),
  }
  return { world, lines, questions, recorded, said: () => lines.join('\n'), pressCtrlC: () => void (pressed = true) }
}

const OWNER_ANSWERS = { 'owner-email': 'owner@example.com', 'google-client-id': 'client-id', 'google-client-secret': 'client-secret' }
const run = (name?: string, extra: Partial<SetupOptions> = {}): SetupOptions => ({ dryRun: false, yes: false, answers: OWNER_ANSWERS, ...(name ? { name } : {}), ...extra })

/** Runs setup expecting it to stop, and returns what it said last. */
async function stopped(cloud: FakeCloudflare, options: SetupOptions, person: string[] | Person = []): Promise<string> {
  const { world, lines } = fakeWorld(cloud, person)
  await expect(setup(world, options)).rejects.toBeInstanceOf(Stop)
  return lines.at(-1) ?? ''
}

/** Runs something that must leave the whole account exactly as it was, having sent Cloudflare no write at all. */
async function unchanged(cloud: FakeCloudflare, action: () => Promise<unknown>): Promise<void> {
  const before = cloud.snapshot()
  const writes = cloud.writes().length
  await action()
  expect(cloud.snapshot()).toBe(before)
  expect(cloud.writes().slice(writes)).toEqual([])
}

describe('the deployment name', () => {
  it('accepts what Cloudflare accepts for a Worker and refuses the rest', () => {
    for (const good of ['backroom', 'corner-shop', 'shop2', 'a'.repeat(63)]) expect(deploymentName(good)).toBe(good)
    for (const bad of ['', 'Corner-Shop', 'corner_shop', '-shop', 'shop-', 'corner shop', 'a'.repeat(64), 'shop.example']) expect(deploymentName(bad)).toBeNull()
  })
})

describe('the repository configuration', () => {
  it('reads the Worker, the database and the id the Deploy button writes, through comments and trailing commas', () => {
    expect(parseRepoConfig('{ // the name\n "name": "shop", /* db */ "d1_databases": [{ "binding": "DB", "database_name": "shop-db", "database_id": "1234", }], "vars": { "URL": "https://example.com//x" }, }')).toEqual({
      worker: 'shop',
      database: 'shop-db',
      databaseId: '1234',
    })
    expect(parseRepoConfig('{ "name": "backroom", "d1_databases": [{ "binding": "DB", "database_name": "backroom" }] }').databaseId).toBeNull()
    expect(() => parseRepoConfig('{ "name": "x" }')).toThrow(Stop)
  })

  it('never carries the database id of the copy wrangler.jsonc names into a build for another copy', () => {
    const fork = [{ binding: 'DB', database_name: 'shop-db', database_id: 'shops-id', migrations_dir: 'migrations' }]
    expect(copyBindings(fork, {})).toEqual(fork)
    expect(copyBindings(fork, { BACKROOM_NAME: 'rehearsal', BACKROOM_DATABASE: 'rehearsal', BACKROOM_DATABASE_ID: '' })).toEqual([{ binding: 'DB', database_name: 'rehearsal', migrations_dir: 'migrations' }])
    expect(copyBindings(fork, { BACKROOM_NAME: 'shop', BACKROOM_DATABASE: 'shop-db', BACKROOM_DATABASE_ID: 'found-id' })).toEqual([{ binding: 'DB', database_name: 'shop-db', database_id: 'found-id', migrations_dir: 'migrations' }])
  })
})

describe('npm run setup', () => {
  it('lists every step on a dry run, names the copy, and calls nothing', async () => {
    const cloud = fakeCloudflare()
    const { world, lines, said } = fakeWorld(cloud)
    expect(await setup(world, { ...run('corner-shop'), dryRun: true })).toBeNull()
    expect(cloud.calls).toEqual([])
    expect(lines.filter((line) => /^\n\d+\. /.test(line))).toHaveLength(12)
    expect(said()).toContain('wrangler versions view <its-version> --name corner-shop --json')
    expect(said()).toContain('wrangler deploy --name corner-shop')
  })

  it('runs as a command with --dry-run, exits 0, names every step and touches no Cloudflare', async () => {
    const result = await runNode(path.join(repoRoot, 'scripts', 'setup.ts'), ['--dry-run', '--name', 'rehearsal-copy'])
    expect(result.code, result.output).toBe(0)
    for (let step = 1; step <= 12; step += 1) expect(result.output).toContain(`\n${step}. `)
    expect(result.output).toContain('rehearsal-copy')
  })

  it('refuses a name Cloudflare would refuse, before doing anything', async () => {
    const result = await runNode(path.join(repoRoot, 'scripts', 'setup.ts'), ['--dry-run', '--name', 'Corner_Shop'])
    expect(result.code).toBe(1)
    expect(result.output).toContain('lowercase letters, numbers and dashes')
  })

  it('refuses the Google client secret on the command line, before doing anything and without repeating it', async () => {
    for (const secret of [['--google-client-secret', 'typed-secret'], ['--google-client-secret=typed-secret']]) {
      const result = await runNode(path.join(repoRoot, 'scripts', 'setup.ts'), ['--dry-run', '--name', 'rehearsal-copy', ...secret])
      expect(result.code, result.output).toBe(1)
      expect(result.output).toContain('GOOGLE_CLIENT_SECRET')
      expect(result.output).not.toContain('typed-secret')
      expect(result.output).not.toContain('\n1. ')
    }
  })

  it('takes the Google client secret from GOOGLE_CLIENT_SECRET in the environment without asking for it', async () => {
    const cloud = fakeCloudflare()
    const { world, questions } = fakeWorld(cloud, { env: { GOOGLE_CLIENT_SECRET: 'secret-from-env' } })
    await setup(world, run('backroom', { answers: { 'owner-email': 'owner@example.com', 'google-client-id': 'client-id' } }))
    expect(cloud.workers.backroom?.secrets.GOOGLE_CLIENT_SECRET).toBe('secret-from-env')
    expect(questions.join('\n')).not.toMatch(/secret/i)
  })

  it('makes a new copy its own database, marks it, deploys, and the copy claims it on its first request', async () => {
    const cloud = fakeCloudflare()
    const { world, lines, questions } = fakeWorld(cloud, ['', 'not an email', 'owner@example.com', 'client-id', 'client-secret'])
    expect(await setup(world, run(undefined, { answers: {} }))).toBe('https://backroom.shop-name.workers.dev')
    expect(cloud.databases).toMatchObject([{ name: 'backroom', tables: 'backroom', owner: 'backroom', fingerprint: null, migrated: 1 }])
    expect(cloud.workers.backroom).toEqual({
      deploys: 1,
      database: cloud.database('backroom').id,
      secrets: { OWNER_EMAIL: 'owner@example.com', GOOGLE_CLIENT_ID: 'client-id', GOOGLE_CLIENT_SECRET: 'client-secret', SESSION_KEY: keyNumbered(1), TOKEN_KEY: keyNumbered(2) },
    })
    expect(cloud.keysMade()).toBe(2)
    expect(cloud.files()).toEqual({})
    expect(questions.join('\n')).not.toMatch(/database/i)
    expect(lines).toContain('       https://backroom.shop-name.workers.dev/api/auth/google/callback')

    expect(await cloud.serve('backroom')).toBe('served')
    expect(cloud.database('backroom').fingerprint).toBe(await deploymentFingerprint(keyNumbered(1)))
  })

  it('run again on a working copy, it asks before updating, makes no key, replaces no secret and writes no second mark', async () => {
    const cloud = fakeCloudflare()
    await setup(fakeWorld(cloud).world, run('backroom'))
    await cloud.serve('backroom')
    const before = structuredClone(cloud.workers.backroom?.secrets)
    const { world, questions } = fakeWorld(cloud, ['y'])
    await setup(world, run('backroom', { answers: {} }))
    expect(questions).toEqual(['Set up Backroom on this account? (y/N): ', expect.stringContaining('Update the copy called backroom')])
    expect(cloud.keysMade()).toBe(2)
    expect(cloud.workers.backroom).toMatchObject({ deploys: 2, secrets: before })
    expect(cloud.databases).toHaveLength(1)
    expect(cloud.calls.filter(matches('INSERT INTO database_owner'))).toHaveLength(1)
    expect(cloud.calls.at(-1)).toEqual(['deploy', '--name', 'backroom'])
    expect(await cloud.serve('backroom')).toBe('served')
  })

  it('changes nothing when the owner does not confirm the update', async () => {
    const cloud = fakeCloudflare()
    await cloud.copy('backroom')
    await unchanged(cloud, async () => expect(await stopped(cloud, run('backroom'), ['n'])).toContain('Nothing was changed'))
  })

  it('stops and changes nothing when Cloudflare cannot say which secrets are set, or says it unreadably', async () => {
    const cloud = fakeCloudflare()
    await cloud.copy('backroom')
    cloud.fail(matches('secret list'), { output: 'fetch failed' })
    await unchanged(cloud, async () => expect(await stopped(cloud, run('backroom', { yes: true }))).toContain('did not say whether a Worker called backroom exists'))
    cloud.before(matches('secret list'), () => ({ code: 0, output: 'Something that is not a list' }))
    await unchanged(cloud, async () => expect(await stopped(cloud, run('backroom', { yes: true }))).toContain('could not read which secrets'))
    expect(cloud.keysMade()).toBe(2)
  })

  it('takes Cloudflare’s not found code for a Worker that does not exist, and makes the keys once', async () => {
    const cloud = fakeCloudflare()
    cloud.before(matches('secret list'), () => ({ code: 1, output: '✘ [ERROR] A request to the Cloudflare API failed.\n  workers.api.error.script_not_found [code: 10007]' }))
    await setup(fakeWorld(cloud).world, run('corner-shop'))
    expect(cloud.keysMade()).toBe(2)
    expect(Object.keys(cloud.workers)).toEqual(['corner-shop'])
  })

  it('makes only the key the Worker is missing, and keeps the one it has', async () => {
    const cloud = fakeCloudflare()
    const { worker } = await cloud.copy('backroom')
    const kept = worker.secrets.SESSION_KEY
    delete worker.secrets.TOKEN_KEY
    await setup(fakeWorld(cloud).world, run('backroom', { yes: true }))
    expect(worker.secrets.SESSION_KEY).toBe(kept)
    expect(worker.secrets.TOKEN_KEY).toBe(keyNumbered(3))
    expect(await cloud.serve('backroom')).toBe('served')
  })

  it('under another name makes a separate copy and never touches the first', async () => {
    const cloud = fakeCloudflare()
    const first = await cloud.copy('backroom')
    const before = JSON.stringify(first)
    await setup(fakeWorld(cloud).world, run('rehearsal'))
    expect(JSON.stringify(first)).toBe(before)
    expect(cloud.workers.rehearsal?.database).toBe(cloud.database('rehearsal').id)
    expect(cloud.database('rehearsal').owner).toBe('rehearsal')
    expect(cloud.calls.filter((args) => args.includes(first.database.id) || args.includes('backroom'))).toEqual([])
  })

  it('refuses a new copy any database of its name that is in use, marked for another copy or another app’s, before migrating, and offers no way to adopt it', async () => {
    const used = [
      { why: 'bound to a copy’s key', state: { tables: 'backroom', fingerprint: 'a'.repeat(64) } as const, says: 'a copy of Backroom has used it' },
      { why: 'holding a business', state: { tables: 'backroom', businesses: 1 } as const, says: 'it holds a business' },
      { why: 'its own old data, marked with its name', state: { tables: 'backroom', owner: 'shop', fingerprint: 'b'.repeat(64), businesses: 1 } as const, says: 'A new copy never takes over a database that is in use' },
      { why: 'marked for another copy', state: { tables: 'backroom', owner: 'cafe' } as const, says: 'marked as belonging to the copy called cafe, not shop' },
      { why: 'another app’s tables', state: { tables: 'foreign' } as const, says: 'belongs to some other app' },
    ]
    for (const { why, state, says } of used) {
      const cloud = fakeCloudflare()
      cloud.create('shop', { migrated: 1, ...state })
      const { world, questions, lines } = fakeWorld(cloud, { answers: ['y', 'yes', 'shop'] })
      await unchanged(cloud, () => expect(setup(world, run('shop', { yes: true })), why).rejects.toBeInstanceOf(Stop))
      expect(lines.at(-1), why).toContain(says)
      expect(lines.at(-1), why).toContain('Nothing was changed. Give the new copy a database of its own. With npm run setup, choose another name: npm run setup -- --name <another-name>')
      expect(questions, why).toEqual([])
      expect(cloud.workers.shop, why).toBeUndefined()
    }
  })

  it('refuses --database for a copy that does not exist yet', async () => {
    const cloud = fakeCloudflare()
    cloud.create('spare')
    await unchanged(cloud, async () => expect(await stopped(cloud, run('shop', { database: 'spare' }))).toContain('--database is only for a copy that is already running'))
  })

  it('uses an empty database of the copy’s name that no copy has used, so a run that failed half way finishes on the next', async () => {
    const cloud = fakeCloudflare()
    cloud.fail(matches('deploy --name shop'))
    expect(await stopped(cloud, run('shop'))).toContain('The deploy did not finish')
    expect(cloud.databases).toMatchObject([{ name: 'shop', owner: 'shop', fingerprint: null }])
    expect(cloud.workers.shop).toBeUndefined()

    const { world, said } = fakeWorld(cloud)
    await setup(world, run('shop'))
    expect(said()).toContain('An empty database called shop is on this account and no copy has used it, so setup will use it.')
    expect(cloud.databases).toHaveLength(1)
    expect(cloud.builtFor()).toEqual({ BACKROOM_NAME: 'shop', BACKROOM_DATABASE: 'shop', BACKROOM_DATABASE_ID: cloud.database('shop').id })
    expect(await cloud.serve('shop')).toBe('served')
  })

  it('lets only one of two setups that reach the same empty database deploy on it', async () => {
    const cloud = fakeCloudflare()
    cloud.before(matches('INSERT INTO database_owner'), () => void (cloud.database('shop').owner = 'another-clone'))
    expect(await stopped(cloud, run('shop'))).toContain('was marked for the copy called another-clone while this ran, so shop was not deployed on it')
    expect(cloud.workers.shop).toBeUndefined()
  })

  it('updates a Deploy button copy whose database has another name from its live binding, with no question about databases', async () => {
    const cloud = fakeCloudflare()
    const { database, worker } = await cloud.copy('shop', 'shop-db')
    const bystander = await cloud.copy('cafe')
    const before = JSON.stringify(bystander)
    const { world, questions, said } = fakeWorld(cloud, ['y'])
    await setup(world, run('shop', { answers: {} }))
    expect(questions).toEqual(['Set up Backroom on this account? (y/N): ', expect.stringContaining('Update the copy called shop')])
    expect(said()).toContain('Its database is shop-db, read from its live binding in Cloudflare; its data stays.')
    expect(cloud.builtFor()).toEqual({ BACKROOM_NAME: 'shop', BACKROOM_DATABASE: 'shop-db', BACKROOM_DATABASE_ID: database.id })
    expect(cloud.writes()).toEqual([
      ['d1', 'migrations', 'apply', 'shop-db', '--remote', '--config', 'dist/backroom/wrangler.json'],
      ['deploy', '--name', 'shop'],
    ])
    expect(cloud.databases.map((each) => each.name)).toEqual(['shop-db', 'cafe'])
    expect(worker.database).toBe(database.id)
    expect(JSON.stringify(bystander)).toBe(before)
    expect(await cloud.serve('shop')).toBe('served')
  })

  it('falls back to the database id the Deploy button wrote into wrangler.jsonc when the binding cannot be read', async () => {
    const cloud = fakeCloudflare()
    const { database } = await cloud.copy('shop', 'shop-db')
    cloud.hideBinding('shop')
    const { world, said } = fakeWorld(cloud, { config: { worker: 'shop', database: 'shop-db', databaseId: database.id } })
    await setup(world, run('shop', { yes: true }))
    expect(said()).toContain('Its database is shop-db, read from wrangler.jsonc in this folder')
    expect(cloud.writes().map((args) => args.slice(0, 4).join(' '))).toEqual(['d1 migrations apply shop-db', 'deploy --name shop'])
  })

  it('stops, changing nothing, when wrangler.jsonc and the live binding name different databases', async () => {
    const cloud = fakeCloudflare()
    await cloud.copy('shop', 'shop-db')
    const { database: other } = await cloud.copy('cafe')
    await unchanged(cloud, async () => {
      expect(await stopped(cloud, run('shop', { yes: true }), { config: { worker: 'shop', database: 'cafe', databaseId: other.id } })).toContain('Cloudflare says shop uses the database called shop-db, but wrangler.jsonc in this folder gives shop another database id')
    })
  })

  it('stops with where to look in the dashboard when the Worker exists and its binding cannot be read, and never falls back to the copy’s name', async () => {
    const cloud = fakeCloudflare()
    await cloud.copy('shop', 'shop-db')
    cloud.create('shop')
    cloud.hideBinding('shop')
    await unchanged(cloud, async () => {
      const last = await stopped(cloud, run('shop', { yes: true }))
      expect(last).toContain('A Worker called shop exists, but the scripts could not read which database it uses, and they never guess.')
      expect(last).toContain('in the Cloudflare dashboard open Workers & Pages, select shop, then Bindings')
      expect(last).toContain('npm run setup -- --name shop --database <that-database-name>')
    })
  })

  it('takes --database for an unreadable binding only when the database is marked as this copy’s, and holds it to the binding when that can be read', async () => {
    const cloud = fakeCloudflare()
    await cloud.copy('shop', 'shop-db')
    await cloud.copy('cafe')
    cloud.create('spare')
    await unchanged(cloud, async () => expect(await stopped(cloud, run('shop', { yes: true, database: 'cafe' }))).toContain('Cloudflare says shop uses the database called shop-db, not cafe'))

    cloud.hideBinding('shop')
    await unchanged(cloud, async () => expect(await stopped(cloud, run('shop', { yes: true, database: 'cafe' }))).toContain('marked as belonging to the copy called cafe, not shop'))
    await unchanged(cloud, async () => expect(await stopped(cloud, run('shop', { yes: true, database: 'spare' }))).toContain('is empty and not marked as shop\'s'))
    await unchanged(cloud, async () => expect(await stopped(cloud, run('shop', { yes: true, database: 'nowhere' }))).toContain('There is no database called nowhere'))

    const { world, said } = fakeWorld(cloud)
    await setup(world, run('shop', { yes: true, database: 'shop-db' }))
    expect(said()).toContain('Its database is shop-db, given with --database')
    expect(cloud.workers.shop?.database).toBe(cloud.database('shop-db').id)
  })

  it('will not update a copy whose database is in use and not marked, which only a copy made by other means can be', async () => {
    const cloud = fakeCloudflare()
    const { database } = await cloud.copy('shop')
    database.owner = null
    await unchanged(cloud, async () => expect(await stopped(cloud, run('shop', { yes: true }))).toContain('"Marking a database by hand"'))
  })

  it('says what to do when the new database cannot be found for its migrations, and deploys nothing', async () => {
    const cloud = fakeCloudflare()
    cloud.fail(matches('d1 migrations'), { output: "Couldn't find a D1 DB named 'backroom' (bound as 'DB') in the API." })
    expect(await stopped(cloud, run('backroom'))).toContain('Wait a minute, then run npm run setup -- --name backroom again')
    expect(cloud.workers).toEqual({})
  })

  it('says what to do when a migration fails, and deploys nothing', async () => {
    const cloud = fakeCloudflare()
    cloud.fail(matches('d1 migrations'), { output: 'Migration 0007_tasks.sql failed' })
    const last = await stopped(cloud, run('backroom'))
    expect(last).toContain('The database changes did not apply. Nothing was deployed')
    expect(last).toContain('0007_tasks.sql')
    expect(cloud.workers).toEqual({})
  })

  it('stops with the command to run when nobody is signed in to Cloudflare', async () => {
    const cloud = fakeCloudflare({ loggedIn: false })
    await unchanged(cloud, async () => expect(await stopped(cloud, run('backroom'))).toContain('npx wrangler login'))
  })

  it('names the Cloudflare account before changing anything, and stops when the person says no', async () => {
    const cloud = fakeCloudflare()
    const { world, lines } = fakeWorld(cloud, { account: 'n' })
    await unchanged(cloud, () => expect(setup(world, run('backroom'))).rejects.toBeInstanceOf(Stop))
    expect(lines).toContain('   Cloudflare account: Example Shop (acc-1)')
    expect(cloud.calls).toEqual([['whoami', '--json']])
  })

  it('stops when the sign-in reaches several accounts and none is chosen, and uses CLOUDFLARE_ACCOUNT_ID when set', async () => {
    const accounts = [
      { id: 'acc-1', name: 'Example Shop' },
      { id: 'acc-2', name: 'Example Cafe' },
    ]
    const cloud = fakeCloudflare({ accounts })
    await unchanged(cloud, async () => expect(await stopped(cloud, run('backroom'))).toContain('Set CLOUDFLARE_ACCOUNT_ID'))
    const chosen = fakeWorld(cloud, { accountId: 'acc-2' })
    await setup(chosen.world, run('backroom'))
    expect(chosen.lines).toContain('   Cloudflare account: Example Cafe (acc-2)')
  })

  it('refuses a Worker of the same name that has none of Backroom’s settings, even with --yes', async () => {
    const cloud = fakeCloudflare()
    cloud.workers.backroom = { secrets: { STRIPE_KEY: 'x' }, database: 'none', deploys: 3 }
    await unchanged(cloud, async () => expect(await stopped(cloud, run('backroom', { yes: true }))).toContain('it is some other app'))
  })

  it('finishes a Worker that exists with its secrets but has never run, on a database of its own, and never on one in use', async () => {
    const cloud = fakeCloudflare()
    cloud.madeByButton('shop')
    const { world, said } = fakeWorld(cloud)
    await setup(world, run('shop', { yes: true, answers: {} }))
    expect(said()).toContain('It has not run Backroom yet. Its database will be shop.')
    expect(cloud.database('shop')).toMatchObject({ owner: 'shop', migrated: 1 })
    expect(await cloud.serve('shop')).toBe('served')

    const taken = fakeCloudflare()
    await taken.copy('cafe', 'shop')
    taken.madeByButton('shop')
    await unchanged(taken, async () => expect(await stopped(taken, run('shop', { yes: true }))).toContain('marked as belonging to the copy called cafe, not shop'))
  })

  it('sets up the Worker WRANGLER_CI_OVERRIDE_NAME names, since that is where Wrangler would deploy', async () => {
    const cloud = fakeCloudflare()
    const { world, said } = fakeWorld(cloud, { env: { WRANGLER_CI_OVERRIDE_NAME: 'real-shop' } })
    await setup(world, run('shop'))
    expect(said()).toContain('real-shop, from WRANGLER_CI_OVERRIDE_NAME in your environment')
    expect(Object.keys(cloud.workers)).toEqual(['real-shop'])
    expect(cloud.database('real-shop').owner).toBe('real-shop')
  })

  it('notes each copy it deploys, for npm run deploy to ask about', async () => {
    const cloud = fakeCloudflare()
    const { world, recorded } = fakeWorld(cloud)
    await setup(world, run('rehearsal'))
    expect(recorded).toEqual(['rehearsal'])
  })
})

const REBIND = { newSessionKey: true, answers: {} }

/** A working copy whose SESSION_KEY was then changed in the dashboard, so it is refused. */
async function copyWithChangedKey(cloud: FakeCloudflare, name: string, database = name) {
  const copy = await cloud.copy(name, database)
  const original = copy.database.fingerprint
  copy.worker.secrets.SESSION_KEY = `changed-in-the-dashboard-${'c'.repeat(32)}`
  expect(await cloud.serve(name)).toBe('refused')
  return { ...copy, original }
}

async function boundToItsWorkersKey(cloud: FakeCloudflare, name: string): Promise<boolean> {
  const worker = cloud.workers[name]
  const database = cloud.databases.find((each) => each.id === worker?.database)
  return database?.fingerprint === (await deploymentFingerprint(worker?.secrets.SESSION_KEY ?? ''))
}

describe('npm run setup -- --new-session-key', () => {
  it('goes on only after both names are typed, says what will happen, and ends with the copy serving on the new key', async () => {
    const cloud = fakeCloudflare()
    const { worker, database, original } = await copyWithChangedKey(cloud, 'shop', 'shop-db')

    for (const answers of [['cafe'], ['shop', 'shop'], ['shop', '']]) {
      await unchanged(cloud, async () => expect(await stopped(cloud, run('shop', REBIND), answers)).toContain('Nothing was changed'))
    }
    await unchanged(cloud, async () => expect(await stopped(cloud, run('shop', { ...REBIND, yes: true }), { interactive: false })).toContain('only for a person at a terminal'))

    const { world, lines, questions } = fakeWorld(cloud, ['shop', 'shop-db'])
    await setup(world, run('shop', REBIND))
    expect(lines).toEqual(
      expect.arrayContaining([
        '   Copy (Worker): shop',
        '   Database: shop-db, read from its live binding in Cloudflare',
        '   Cloudflare account: Example Shop (acc-1)',
        '   The database shop-db will accept only the copy shop from now on; any other copy using it will be refused.',
      ]),
    )
    expect(questions.slice(1)).toEqual(['Type the name of the copy to go on: ', 'Type the name of its database: '])
    expect(worker.secrets.SESSION_KEY).toBe(keyNumbered(3))
    expect(database.fingerprint).toBe(await deploymentFingerprint(keyNumbered(3)))
    expect(database.fingerprint).not.toBe(original)
    expect(await cloud.serve('shop')).toBe('served')
    expect(cloud.files()).toEqual({})
    expect(cloud.writes().map((args) => args.slice(0, 2).join(' '))).toEqual(['d1 execute', 'secret bulk'])
  })

  it('refuses, writing nothing, when the binding cannot be read, even with the database named and wrangler.jsonc agreeing', async () => {
    const cloud = fakeCloudflare()
    const { database } = await copyWithChangedKey(cloud, 'shop', 'shop-db')
    cloud.hideBinding('shop')
    const person = { answers: ['shop', 'shop-db'], config: { worker: 'shop', database: 'shop-db', databaseId: database.id } }
    for (const extra of [{}, { database: 'shop-db' }]) {
      await unchanged(cloud, async () => {
        const last = await stopped(cloud, run('shop', { ...REBIND, ...extra }), person)
        expect(last).toContain('A new SESSION_KEY is made only when Cloudflare itself confirms which database shop is bound to. Nothing was changed.')
        expect(last).toContain('docs/deploy.md, "Binding a database to a key by hand"')
      })
    }
  })

  it('refuses, writing nothing, when the database named is not the one the Worker is bound to', async () => {
    const cloud = fakeCloudflare()
    await copyWithChangedKey(cloud, 'shop', 'shop-db')
    await cloud.copy('cafe')
    await unchanged(cloud, async () => expect(await stopped(cloud, run('shop', { ...REBIND, database: 'cafe' }), ['shop', 'cafe'])).toContain('Cloudflare says shop uses the database called shop-db, not cafe'))
    await unchanged(cloud, async () => expect(await stopped(cloud, run('shop', REBIND), ['shop', 'cafe'])).toContain('That was not the name of the database'))
  })

  it('refuses a Worker that is not there, one without Backroom’s secrets, and a database no copy has claimed', async () => {
    const cloud = fakeCloudflare()
    await unchanged(cloud, async () => expect(await stopped(cloud, run('shop', REBIND))).toContain('shop has never run, so there is no key to replace'))
    const { worker, database } = await cloud.copy('shop')
    delete worker.secrets.TOKEN_KEY
    await unchanged(cloud, async () => expect(await stopped(cloud, run('shop', REBIND), ['shop', 'shop'])).toContain('is missing TOKEN_KEY'))
    worker.secrets.TOKEN_KEY = keyNumbered(9)
    database.fingerprint = null
    await unchanged(cloud, async () => expect(await stopped(cloud, run('shop', REBIND), ['shop', 'shop'])).toContain('is not bound to any key yet'))
  })

  it('never lets a copy pointed at another copy’s database take it over, by any input, the refusal page’s command included', async () => {
    const cloud = fakeCloudflare()
    const cafe = await cloud.copy('cafe')
    const cafeBefore = JSON.stringify(cafe)
    const cafeConfigs: RepoConfig[] = [
      { worker: 'shop', database: 'cafe', databaseId: null },
      { worker: 'shop', database: 'cafe', databaseId: cafe.database.id },
    ]
    const intact = async () => {
      expect(JSON.stringify(cafe)).toBe(cafeBefore)
      expect(await cloud.serve('cafe')).toBe('served')
    }

    // Before shop exists: every way to name cafe's database for it.
    await unchanged(cloud, () => stopped(cloud, run('shop', { database: 'cafe', yes: true })))
    for (const config of cafeConfigs) await unchanged(cloud, () => stopped(cloud, run('shop', { yes: true }), { config, answers: ['cafe', 'yes', 'y'] }))
    await intact()

    // Shop set up properly has a database of its own; naming cafe's for it is refused whether or not its binding can be read.
    const asked = fakeWorld(cloud)
    await setup(asked.world, run('shop'))
    expect(asked.questions.join('\n')).not.toMatch(/database/i)
    expect(cloud.workers.shop?.database).toBe(cloud.database('shop').id)
    await unchanged(cloud, () => stopped(cloud, run('shop', { database: 'cafe', yes: true })))
    await unchanged(cloud, () => stopped(cloud, run('shop', { yes: true }), { config: cafeConfigs[1] }))
    cloud.hideBinding('shop')
    await unchanged(cloud, () => stopped(cloud, run('shop', { database: 'cafe', yes: true })))
    await unchanged(cloud, () => stopped(cloud, run('shop', { yes: true }), { config: cafeConfigs[1] }))
    cloud.showBinding('shop')
    await intact()

    // Shop bound to cafe's database outside these scripts, as in the dashboard: refused by the Worker, and then by every script.
    const shop = cloud.workers.shop
    if (!shop) throw new Error('shop was not set up')
    shop.database = cafe.database.id
    expect(await cloud.serve('shop')).toBe('refused')
    await unchanged(cloud, async () => expect(await stopped(cloud, run('shop', { yes: true }))).toContain('marked as belonging to the copy called cafe, not shop'))
    for (const extra of [{}, { database: 'cafe' }]) {
      await unchanged(cloud, async () => expect(await stopped(cloud, run('shop', { ...REBIND, ...extra }), ['shop', 'cafe'])).toContain('marked as belonging to the copy called cafe, not shop'))
    }
    cloud.hideBinding('shop')
    await unchanged(cloud, () => stopped(cloud, run('shop', { ...REBIND, database: 'cafe' }), ['shop', 'cafe']))
    expect(await cloud.serve('shop')).toBe('refused')
    await intact()
    expect(cloud.calls.filter(matches('INSERT INTO deployment'))).toEqual([])
    expect(cafe.database.migrated).toBe(1)
  })

  describe('when it is cut short', () => {
    const writesFingerprint = matches('INSERT INTO deployment')
    const installsKey = matches('secret bulk')
    const cuts: Array<{ at: string; cut: (cloud: FakeCloudflare, world: ReturnType<typeof fakeWorld>) => void; leaves: 'as it was' | 'unknown' }> = [
      { at: 'Ctrl+C before the database is written', cut: (_, world) => world.pressCtrlC(), leaves: 'as it was' },
      { at: 'the database write fails', cut: (cloud) => cloud.fail(writesFingerprint), leaves: 'as it was' },
      { at: 'the database write lands but its answer is lost', cut: (cloud) => cloud.fail(writesFingerprint, { lands: true }), leaves: 'as it was' },
      { at: 'Ctrl+C between the database write and the key', cut: (cloud, world) => cloud.before(writesFingerprint, () => world.pressCtrlC()), leaves: 'as it was' },
      { at: 'the key is not installed', cut: (cloud) => cloud.fail(installsKey), leaves: 'as it was' },
      { at: 'the key is installed but its answer is lost', cut: (cloud) => cloud.fail(installsKey, { lands: true }), leaves: 'unknown' },
      {
        at: 'Wrangler dies while installing the key',
        cut: (cloud) =>
          cloud.before(installsKey, () => {
            throw new Error('spawn wrangler EPIPE')
          }),
        leaves: 'as it was',
      },
      {
        at: 'the key is not installed and the database cannot be put back',
        cut: (cloud) => {
          cloud.fail(installsKey)
          cloud.before(writesFingerprint, () => undefined)
          cloud.fail(writesFingerprint)
        },
        leaves: 'unknown',
      },
      {
        at: 'Ctrl+C while the key is installed and again while the database is put back',
        cut: (cloud, world) => {
          cloud.before(installsKey, () => {
            world.pressCtrlC()
            return { code: 130, output: '' }
          })
          cloud.before(writesFingerprint, () => undefined)
          cloud.before(writesFingerprint, () => {
            throw new Error('spawn wrangler EINTR')
          })
        },
        leaves: 'unknown',
      },
    ]

    for (const { at, cut, leaves } of cuts) {
      it(`says truthfully what was done and is repaired by running it again: ${at}`, async () => {
        const cloud = fakeCloudflare()
        const { worker, database, original } = await copyWithChangedKey(cloud, 'shop', 'shop-db')
        const keyBefore = worker.secrets.SESSION_KEY
        const world = fakeWorld(cloud, ['shop', 'shop-db'])
        cut(cloud, world)
        await expect(setup(world.world, run('shop', REBIND))).rejects.toBeInstanceOf(Stop)

        const last = world.lines.at(-1) ?? ''
        expect(last).toMatch(/^\nSetup stopped: /)
        expect(last).not.toMatch(/still works|keeps working/)
        expect(cloud.files()).toEqual({})
        if (leaves === 'as it was') {
          expect(database.fingerprint).toBe(original)
          expect(worker.secrets.SESSION_KEY).toBe(keyBefore)
        }
        if (at !== 'Ctrl+C before the database is written') {
          expect(last).toContain('open it in a browser: if it says it cannot open its data, run npm run setup -- --name shop --new-session-key again')
          expect(last).toContain('Running it again is always safe: it needs no earlier key')
        }
        // Whatever key the database is now bound to, the next run needs none of them.
        const again = fakeWorld(cloud, ['shop', 'shop-db'])
        await setup(again.world, run('shop', REBIND))
        expect(await boundToItsWorkersKey(cloud, 'shop')).toBe(true)
        expect(await cloud.serve('shop')).toBe('served')
      })
    }

    it('says which step it stopped at, and whether the database was put back', async () => {
      const cloud = fakeCloudflare()
      await copyWithChangedKey(cloud, 'shop')
      cloud.fail(installsKey, { lands: true })
      expect(await stopped(cloud, run('shop', REBIND), ['shop', 'shop'])).toContain(
        'Setup bound shop to a new key, then stopped at the step that gives shop the key, so shop may or may not have it. Setup then wrote back the fingerprint shop had before, and Cloudflare accepted that.',
      )
      cloud.fail(writesFingerprint, { times: 2 })
      expect(await stopped(cloud, run('shop', REBIND), ['shop', 'shop'])).toContain(
        'The run stopped at the step that binds shop to the new key, so shop may or may not have taken it. shop\'s SESSION_KEY was not touched. Setup then tried to write back the fingerprint shop had before, and Cloudflare did not confirm that either.',
      )
    })
  })
})

describe('Ctrl+C in the real terminal', () => {
  async function interrupted(lines: string[]) {
    const folder = await mkdtemp(path.join(tmpdir(), 'backroom-interrupt-'))
    try {
      const script = path.join(folder, 'interrupt.ts')
      await writeFile(script, [`import { realWorld } from ${JSON.stringify(pathToFileURL(path.join(repoRoot, 'scripts', 'setup.ts')).href)}`, 'const world = realWorld()', ...lines].join('\n'))
      return await runNode(script, [])
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }

  it('deletes the temporary secrets file and ends the run', async () => {
    const result = await interrupted([`const { file } = await world.writeSecretsFile({ SESSION_KEY: 'x' })`, 'console.log(file)', `process.emit('SIGINT', 'SIGINT')`, 'await new Promise((resolve) => setTimeout(resolve, 5_000))'])
    const file = result.output.trim().split(/\r?\n/)[0] ?? ''
    expect(file).toMatch(/secrets\.json$/)
    expect(result.code).toBe(130)
    expect(existsSync(file)).toBe(false)
  })

  it('still deletes the file but lets the run go on to undo its step while the re-bind holds it', async () => {
    const result = await interrupted([
      'const hold = world.holdInterrupt()',
      `const { file } = await world.writeSecretsFile({ SESSION_KEY: 'x' })`,
      'console.log(file)',
      `process.emit('SIGINT', 'SIGINT')`,
      'console.log(`pressed ${hold.interrupted()}`)',
      'hold.release()',
    ])
    const [file = '', pressed] = result.output.trim().split(/\r?\n/)
    expect(pressed).toBe('pressed true')
    expect(result.code).toBe(0)
    expect(existsSync(file)).toBe(false)
  })
})

describe('npm run deploy-button', () => {
  it('points the README button at a repository', async () => {
    // Before and after the operator points it at their own repository.
    const readme = await readFile(path.join(repoRoot, 'README.md'), 'utf8')
    expect(buttonRepository(readme)).toMatch(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/)
    const pointed = withRepositoryUrl(readme, 'https://github.com/example-shop/backroom.git')
    expect(buttonRepository(pointed)).toBe('https://github.com/example-shop/backroom')
    expect(() => withRepositoryUrl(readme, 'not a url')).toThrow(/GitHub repository/)
  })
})
