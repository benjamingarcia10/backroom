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
  env?: Record<string, string>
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
    env: clone.env ?? {},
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
    expect(said()).toContain('Deploying the Worker shop with the database shop-db (a copy that has not run yet).')
    expect(made).toMatchObject({ tables: 'backroom', owner: 'shop', migrated: 1 })
    expect(cloud.workers.shop?.database).toBe(made.id)
  })

  describe('in the first build the Deploy to Cloudflare button runs', () => {
    const BUILD = { WORKERS_CI: '1', WRANGLER_CI_MATCH_TAG: 'tag-of-the-worker' }
    const states = [
      { state: 'no deployment', placeholder: false },
      { state: 'a live version with no database bound', placeholder: true },
    ]
    for (const { state, placeholder } of states) {
      for (const withId of [true, false]) {
        it(`migrates, marks and deploys a Worker that exists with its secrets and ${state}, ${withId ? 'with' : 'without'} a database id in wrangler.jsonc, then updates it in place`, async () => {
          const cloud = fakeCloudflare()
          const bystander = await cloud.copy('cafe')
          const before = JSON.stringify(bystander)
          const worker = cloud.madeByButton('shop', placeholder)
          const keys = structuredClone(worker.secrets)
          const made = cloud.create('shop-db')
          const config = { worker: 'shop', database: 'shop-db', databaseId: withId ? made.id : null }

          const first = fakeWorld(cloud, { config, interactive: false, env: BUILD })
          await deploy(first.world, {})
          expect(first.lines[0]).toBe('Deploying the Worker shop with the database shop-db (a copy that has not run yet).')
          expect(first.said()).not.toContain('Not checked')
          expect(made).toMatchObject({ tables: 'backroom', owner: 'shop', migrated: 1 })
          expect(worker).toMatchObject({ database: made.id, secrets: keys })
          expect(cloud.databases).toHaveLength(2)
          expect(await cloud.serve('shop')).toBe('served')

          const second = fakeWorld(cloud, { config, interactive: false, env: BUILD })
          await deploy(second.world, {})
          expect(second.lines[0]).toBe('Deploying the Worker shop with the database shop-db (read from its live binding in Cloudflare).')
          expect(made.migrated).toBe(2)
          expect(await cloud.serve('shop')).toBe('served')

          const clone = fakeWorld(cloud, { config })
          await deploy(clone.world, { name: 'shop' })
          expect(cloud.calls.filter(matches('INSERT INTO database_owner'))).toHaveLength(1)
          expect(JSON.stringify(bystander)).toBe(before)
        })
      }
    }

    it('deploys on a Worker Cloudflare made with no secrets listed yet, which only its own build may take for this copy', async () => {
      for (const placeholder of [false, true]) {
        const cloud = fakeCloudflare()
        cloud.madeByButton('shop', placeholder).secrets = {}
        const made = cloud.create('shop-db')
        const config = { worker: 'shop', database: 'shop-db', databaseId: made.id }
        if (placeholder) expect(await stopped(cloud, { name: 'shop' }, { config })).toContain('it is some other app')
        await deploy(fakeWorld(cloud, { config, interactive: false, env: BUILD }).world, {})
        expect(made.owner).toBe('shop')
      }
    })

    it('makes the database when Cloudflare has not, for a Worker that exists and has never run', async () => {
      const cloud = fakeCloudflare()
      cloud.madeByButton('shop')
      await deploy(fakeWorld(cloud, { config: { worker: 'shop', database: 'shop-db', databaseId: null }, interactive: false, env: BUILD }).world, {})
      expect(cloud.database('shop-db')).toMatchObject({ owner: 'shop', migrated: 1 })
      expect(cloud.workers.shop?.database).toBe(cloud.database('shop-db').id)
    })

    it('checks, marks and deploys under WRANGLER_CI_OVERRIDE_NAME when wrangler.jsonc still carries another name, and the second build is not refused', async () => {
      const cloud = fakeCloudflare()
      cloud.madeByButton('real-shop')
      const made = cloud.create('shop-db')
      const env = { ...BUILD, WRANGLER_CI_OVERRIDE_NAME: 'real-shop' }
      const config = { worker: 'backroom', database: 'shop-db', databaseId: made.id }
      for (const build of [1, 2]) {
        const { world, said } = fakeWorld(cloud, { config, interactive: false, env })
        await deploy(world, {})
        expect(said(), `build ${build}`).toContain('Copy: real-shop, from WRANGLER_CI_OVERRIDE_NAME, which Wrangler deploys to in place of backroom.')
      }
      expect(made).toMatchObject({ owner: 'real-shop', migrated: 2 })
      expect(Object.keys(cloud.workers)).toEqual(['real-shop'])
      expect(cloud.workers['real-shop']).toMatchObject({ deploys: 2, database: made.id })
      expect(cloud.calls.filter((args) => args.includes('backroom'))).toEqual([])
    })

    it('refuses a second button copy whose configured database is the first copy’s, before migrating, and says what to do on Cloudflare’s form', async () => {
      for (const placeholder of [false, true]) {
        const cloud = fakeCloudflare()
        const first = await cloud.copy('backroom')
        const before = JSON.stringify(first)
        cloud.madeByButton('second', placeholder)
        for (const databaseId of [first.database.id, null]) {
          const last = await stopped(cloud, {}, { config: { worker: 'second', database: 'backroom', databaseId }, interactive: false, env: BUILD })
          expect(last).toContain('The database called backroom is marked as belonging to the copy called backroom, not second. Nothing was changed.')
          expect(last).toContain('delete the Worker called second in the Cloudflare dashboard (not the database), press the button again and type a different database name on Cloudflare\'s form')
        }
        expect(JSON.stringify(first)).toBe(before)
        expect(await cloud.serve('backroom')).toBe('served')
      }
    })

    it('goes on without the check it is refused permission for, says so, marks nothing, and only inside Cloudflare’s build', async () => {
      const reads = [
        { refused: 'secret list', says: 'which secrets shop has' },
        { refused: 'deployments status', says: 'which database shop is bound to' },
        { refused: 'd1 list', says: 'whose the database called shop-db is' },
        { refused: 'd1 execute', says: 'whose the database called shop-db is' },
      ]
      for (const { refused, says } of reads) {
        const cloud = fakeCloudflare()
        const { database, worker } = await cloud.copy('shop', 'shop-db')
        database.owner = null
        cloud.refuse(matches(refused))
        const config = { worker: 'shop', database: 'shop-db', databaseId: database.id }

        expect(await stopped(cloud, {}, { config, interactive: false }), refused).toMatch(/Nothing was changed/)
        expect(await stopped(cloud, {}, { config, interactive: false, env: { WORKERS_CI: '1' } }), refused).toMatch(/Nothing was changed/)
        expect(await stopped(cloud, {}, { config, interactive: false, env: { WRANGLER_CI_MATCH_TAG: 'tag' } }), refused).toMatch(/Nothing was changed/)

        const { world, said } = fakeWorld(cloud, { config, interactive: false, env: BUILD })
        if (refused === 'secret list' || refused === 'deployments status') {
          // The database itself can still be read, so its owner is still checked: in use and not marked is refused.
          await expect(deploy(world, {}), refused).rejects.toBeInstanceOf(Stop)
          database.owner = 'shop'
          await deploy(fakeWorld(cloud, { config, interactive: false, env: BUILD }).world, {})
        } else {
          await deploy(world, {})
          expect(said(), refused).toContain("Not checked, because Cloudflare refused this build's token:")
          expect(said(), refused).toContain(says)
          expect(database.owner, refused).toBeNull()
        }
        expect(worker.deploys, refused).toBe(2)
        expect(worker.database, refused).toBe(database.id)
        expect(cloud.calls.filter(matches('INSERT INTO d')), refused).toEqual([])
      }
    })

    it('still stops inside Cloudflare’s build on a failure that is not a refusal of permission', async () => {
      const cloud = fakeCloudflare()
      const { database } = await cloud.copy('shop', 'shop-db')
      const config = { worker: 'shop', database: 'shop-db', databaseId: null }
      cloud.hideBinding('shop')
      expect(await stopped(cloud, {}, { config, interactive: false, env: BUILD })).toContain('they never guess')
      cloud.showBinding('shop')
      cloud.fail(matches('d1 list'), { output: 'fetch failed' })
      expect(await stopped(cloud, {}, { config, interactive: false, env: BUILD })).toContain('Could not list the databases')
      expect(database.migrated).toBe(1)
    })

    it('leaves a copy that skipped the check for lack of permission to the Worker’s own guard when the database is another copy’s', async () => {
      const cloud = fakeCloudflare()
      const cafe = await cloud.copy('cafe')
      const fingerprint = cafe.database.fingerprint
      cloud.madeByButton('shop')
      cloud.refuse(matches('d1 execute'))
      const { world, said } = fakeWorld(cloud, { config: { worker: 'shop', database: 'cafe', databaseId: cafe.database.id }, interactive: false, env: BUILD })
      await deploy(world, {})
      expect(said()).toContain('The app itself still refuses a database that is bound to another copy')
      expect(await cloud.serve('shop')).toBe('refused')
      expect(await cloud.serve('cafe')).toBe('served')
      expect(cafe.database).toMatchObject({ fingerprint, owner: 'cafe' })
      // With the token refused D1 reads, the re-bind cannot run either: it needs the mark, which it cannot read.
    })
  })

  it('refuses, before migrating, a database that belongs to another copy, however the copy came to point at it', async () => {
    const cloud = fakeCloudflare()
    const cafe = await cloud.copy('cafe')
    const fork = { worker: 'shop', database: 'cafe', databaseId: cafe.database.id }
    expect(await stopped(cloud, {}, { config: fork })).toContain('marked as belonging to the copy called cafe, not shop')
    expect(await stopped(cloud, { name: 'shop', database: 'cafe' })).toContain('--database is only for a copy that is already running')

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
    const base = { wrangler: cloud.wrangler, build: cloud.build, builtConfig: async () => 'dist/backroom/wrangler.json', configured: async () => UPSTREAM, interactive: false, env: {}, log: (line: string) => lines.push(line) }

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
