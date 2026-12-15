import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { deploy, type DeployOptions, type DeployWorld } from '../../scripts/deploy.ts'
import { readCopies, recordCopy } from '../../scripts/lib/copies.ts'
import { Stop, type RepoConfig } from '../../scripts/lib/copy.ts'
import { rehearse, type RehearseWorld } from '../../scripts/rehearse.ts'
import { setup, type SetupWorld } from '../../scripts/setup.ts'
import { fakeCloudflare, matches, UPSTREAM, type FakeCloudflare } from './fake-cloudflare.ts'

interface Clone {
  /** The copies setup has deployed from this clone. */
  copies?: string[]
  answers?: string[]
  interactive?: boolean
  /** wrangler.jsonc in this clone. */
  config?: RepoConfig
}

function fakeWorld(cloud: FakeCloudflare, clone: Clone = {}) {
  const lines: string[] = []
  const answers = [...(clone.answers ?? [])]
  let builds = 0
  const world: DeployWorld = {
    wrangler: cloud.wrangler,
    build: (env) => {
      builds += 1
      return cloud.build(env)
    },
    builtConfig: async () => (builds > 0 ? 'dist/backroom/wrangler.json' : null),
    configured: async () => clone.config ?? UPSTREAM,
    copies: async () => clone.copies ?? [],
    ask: async () => answers.shift() ?? '',
    interactive: clone.interactive ?? true,
    log: (line) => lines.push(line),
  }
  return { world, lines, said: () => lines.join('\n') }
}

async function stopped(cloud: FakeCloudflare, options: DeployOptions, clone: Clone = {}): Promise<string> {
  const { world, lines } = fakeWorld(cloud, clone)
  const before = cloud.snapshot()
  const writes = cloud.writes().length
  await expect(deploy(world, options)).rejects.toBeInstanceOf(Stop)
  expect(cloud.snapshot()).toBe(before)
  expect(cloud.writes().slice(writes)).toEqual([])
  return lines.at(-1) ?? ''
}

const MIGRATE = (database: string) => ['d1', 'migrations', 'apply', database, '--remote', '--config', 'dist/backroom/wrangler.json']

describe('npm run deploy', () => {
  it('names the Worker and database first, then builds, migrates and deploys the copy wrangler.jsonc names', async () => {
    const cloud = fakeCloudflare()
    const { database } = await cloud.copy('backroom')
    const { world, lines } = fakeWorld(cloud)
    await deploy(world, {})
    expect(lines[0]).toBe('Deploying the Worker backroom with the database backroom (read from its live binding in Cloudflare).')
    expect(cloud.builtFor()).toEqual({ BACKROOM_NAME: 'backroom', BACKROOM_DATABASE: 'backroom', BACKROOM_DATABASE_ID: database.id })
    expect(cloud.writes()).toEqual([MIGRATE('backroom'), ['deploy', '--name', 'backroom']])
  })

  it('updates a named copy, from --name or an exported BACKROOM_NAME, and says which', async () => {
    const cloud = fakeCloudflare()
    await cloud.copy('backroom')
    await cloud.copy('rehearsal')
    const flagged = fakeWorld(cloud, { copies: ['rehearsal'], interactive: false })
    await deploy(flagged.world, { name: 'rehearsal' })
    expect(flagged.lines[0]).toBe('Copy: rehearsal, from --name.')
    const exported = fakeWorld(cloud, { interactive: false })
    await deploy(exported.world, { envName: 'rehearsal' })
    expect(exported.lines[0]).toBe('Copy: rehearsal, from BACKROOM_NAME in your environment.')
    expect(cloud.writes()).toEqual([MIGRATE('rehearsal'), ['deploy', '--name', 'rehearsal'], MIGRATE('rehearsal'), ['deploy', '--name', 'rehearsal']])
    expect(cloud.workers.backroom?.deploys).toBe(1)
  })

  it('asks which copy when setup made named copies from this clone and no name was given, and stops when nobody can be asked', async () => {
    const cloud = fakeCloudflare()
    await cloud.copy('backroom')
    await cloud.copy('rehearsal')
    const asked = fakeWorld(cloud, { copies: ['backroom', 'rehearsal'], answers: ['rehearsal'] })
    await deploy(asked.world, {})
    expect(cloud.writes()).toEqual([MIGRATE('rehearsal'), ['deploy', '--name', 'rehearsal']])
    expect(await stopped(cloud, {}, { copies: ['rehearsal'], answers: ['neither'] })).toContain('That is not one of backroom, rehearsal')
    expect(await stopped(cloud, {}, { copies: ['rehearsal'], interactive: false })).toContain('npm run deploy -- --name <name>')
  })

  it('finds a Deploy button copy’s database from its live binding, or from the id in the fork’s wrangler.jsonc, and never from the copy’s name', async () => {
    const cloud = fakeCloudflare()
    const { database, worker } = await cloud.copy('shop', 'shop-db')
    const decoy = cloud.create('shop', { tables: 'backroom', migrated: 1 })

    const named = fakeWorld(cloud)
    await deploy(named.world, { name: 'shop' })
    expect(named.said()).toContain('Deploying the Worker shop with the database shop-db (read from its live binding in Cloudflare).')

    cloud.hideBinding('shop')
    const fork = fakeWorld(cloud, { config: { worker: 'shop', database: 'shop-db', databaseId: database.id } })
    await deploy(fork.world, {})
    expect(fork.said()).toContain('Deploying the Worker shop with the database shop-db (read from wrangler.jsonc in this folder).')

    expect(cloud.writes()).toEqual([MIGRATE('shop-db'), ['deploy', '--name', 'shop'], MIGRATE('shop-db'), ['deploy', '--name', 'shop']])
    expect(worker.database).toBe(database.id)
    expect(decoy).toMatchObject({ migrated: 1, owner: null })
  })

  it('stops with where to look in the dashboard when the binding cannot be read and wrangler.jsonc has no id for this copy', async () => {
    const cloud = fakeCloudflare()
    await cloud.copy('shop', 'shop-db')
    cloud.create('shop')
    cloud.hideBinding('shop')
    for (const config of [UPSTREAM, { worker: 'shop', database: 'shop-db', databaseId: null }, { worker: 'cafe', database: 'cafe-db', databaseId: 'cafes-id' }]) {
      const last = await stopped(cloud, { name: 'shop' }, { config })
      expect(last).toContain('the scripts could not read which database it uses, and they never guess')
      expect(last).toContain('npm run deploy -- --name shop --database <that-database-name>')
    }
    expect(await stopped(cloud, { name: 'shop', database: 'shop' })).toContain('is empty and not marked as shop\'s')
    await deploy(fakeWorld(cloud).world, { name: 'shop', database: 'shop-db' })
    expect(cloud.writes().at(-2)).toEqual(MIGRATE('shop-db'))
  })

  it('deploys the first build of a Deploy button copy on its new, empty database and marks it', async () => {
    const cloud = fakeCloudflare()
    const made = cloud.create('shop-db')
    const { world, said } = fakeWorld(cloud, { config: { worker: 'shop', database: 'shop-db', databaseId: made.id }, interactive: false })
    await deploy(world, {})
    expect(said()).toContain('Deploying the Worker shop with the database shop-db (a new copy).')
    expect(made).toMatchObject({ tables: 'backroom', owner: 'shop', migrated: 1 })
    expect(cloud.workers.shop?.database).toBe(made.id)
  })

  it('refuses, before migrating, a database that belongs to another copy, however the copy came to point at it', async () => {
    const cloud = fakeCloudflare()
    const cafe = await cloud.copy('cafe')
    const fork = { worker: 'shop', database: 'cafe', databaseId: cafe.database.id }
    expect(await stopped(cloud, {}, { config: fork })).toContain('marked as belonging to the copy called cafe, not shop')
    expect(await stopped(cloud, { name: 'shop', database: 'cafe' })).toContain('--database is only for a copy that already exists')

    cloud.workers.shop = { secrets: { ...cafe.worker.secrets, SESSION_KEY: `shops-own-key-${'s'.repeat(32)}` }, database: cafe.database.id, deploys: 1 }
    expect(await stopped(cloud, { name: 'shop' })).toContain('marked as belonging to the copy called cafe, not shop')
    expect(await stopped(cloud, {}, { config: fork })).toContain('marked as belonging to the copy called cafe, not shop')
    expect(await cloud.serve('shop')).toBe('refused')
    expect(await cloud.serve('cafe')).toBe('served')
  })

  it('sends a copy that does not exist to setup, refuses a bad name, and deploys nothing when the migrations fail', async () => {
    const cloud = fakeCloudflare()
    expect(await stopped(cloud, { name: 'shop' })).toContain('Make the copy with: npm run setup -- --name shop')
    expect(await stopped(cloud, { name: 'Bad Name' })).toContain('cannot be a Worker name')
    await cloud.copy('backroom')
    cloud.fail(matches('d1 migrations'), { output: 'Migration 0007_tasks.sql failed' })
    const { world, lines } = fakeWorld(cloud)
    await expect(deploy(world, {})).rejects.toBeInstanceOf(Stop)
    expect(lines.at(-1)).toContain('nothing was deployed')
    expect(cloud.workers.backroom?.deploys).toBe(1)
  })
})

describe('setup, deploy and rehearse', () => {
  it('find the same database for a copy whose Worker and database have different names', async () => {
    const cloud = fakeCloudflare()
    const { database } = await cloud.copy('shop', 'shop-db')
    cloud.create('shop')
    const lines: string[] = []
    const base = { wrangler: cloud.wrangler, build: cloud.build, builtConfig: async () => 'dist/backroom/wrangler.json', configured: async () => UPSTREAM, interactive: false, log: (line: string) => lines.push(line) }

    const setupWorld: SetupWorld = { ...base, ask: async () => 'y', writeSecretsFile: cloud.writeSecretsFile, randomKey: cloud.randomKey, holdInterrupt: () => ({ interrupted: () => false, release: () => undefined }), accountId: null, recordCopy: async () => undefined, nodeMajor: 24, hasPackages: true }
    await setup(setupWorld, { dryRun: false, yes: true, answers: {}, name: 'shop' })
    expect(cloud.builtFor()?.BACKROOM_DATABASE_ID).toBe(database.id)

    const deployWorld: DeployWorld = { ...base, copies: async () => [], ask: async () => '' }
    await deploy(deployWorld, { name: 'shop' })
    expect(cloud.builtFor()?.BACKROOM_DATABASE_ID).toBe(database.id)

    const rehearseWorld: RehearseWorld = {
      ...base,
      fetch: async (url) => (url.endsWith('/api/auth/google/start') ? new Response(null, { status: 302, headers: { location: 'https://accounts.google.com/o/oauth2/v2/auth' } }) : Response.json({ ok: true, migrations: 1, setup: true, businessName: 'Corner Shop', viewer: null })),
      startTail: async () => ({ events: [], failure: () => null, stop: async () => undefined }),
      wait: async () => undefined,
      localMigrations: async () => 1,
    }
    await rehearse(rehearseWorld, { url: 'https://shop.shop-name.workers.dev', worker: null, session: null, writes: false, watchMinutes: 0, waitForCron: false })

    expect(lines).toContain('   Its database is shop-db, read from its live binding in Cloudflare; its data stays.')
    expect(lines).toContain('Deploying the Worker shop with the database shop-db (read from its live binding in Cloudflare).')
    expect(lines).toContain('ok   database: shop uses the database shop-db, read from its live binding in Cloudflare, and it is marked as its own')
    expect(cloud.writes().filter(matches('d1 migrations'))).toEqual([MIGRATE('shop-db'), MIGRATE('shop-db')])
    expect(cloud.database('shop')).toMatchObject({ migrated: 0, owner: null })
  })
})

describe('the record of copies', () => {
  it('keeps each name once, in a file outside the repository content', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'backroom-copies-'))
    try {
      const file = path.join(folder, 'backroom-copies.json')
      expect(await readCopies(file)).toEqual([])
      await recordCopy('rehearsal', file)
      await recordCopy('backroom', file)
      await recordCopy('rehearsal', file)
      expect(await readCopies(file)).toEqual(['backroom', 'rehearsal'])
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ copies: ['backroom', 'rehearsal'] })
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })
})
