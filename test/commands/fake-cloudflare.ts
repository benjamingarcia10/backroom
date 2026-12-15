import type { RepoConfig } from '../../scripts/lib/copy.ts'
import type { RunResult } from '../../scripts/lib/run.ts'
import { deploymentFingerprint } from '../../src/shared/fingerprint.ts'
import { configurationProblem } from '../../src/shared/keys.ts'

const ok = (output = ''): RunResult => ({ code: 0, output })
const failed = (output: string): RunResult => ({ code: 1, output: `✘ [ERROR] ${output}` })

export interface FakeDatabase {
  id: string
  name: string
  tables: 'none' | 'backroom' | 'foreign'
  owner: string | null
  fingerprint: string | null
  businesses: number
  /** How many times migrations were applied to it. */
  migrated: number
}

export interface FakeWorker {
  secrets: Record<string, string>
  /** The id of the database bound as DB. */
  database: string
  deploys: number
}

interface Fault {
  when: (args: string[]) => boolean
  /** Returns what Wrangler prints instead, or nothing to let the command run. May throw, as a dropped process would. */
  act: () => RunResult | void
  /** The command takes effect at Cloudflare even though the answer says it failed. */
  lands: boolean
  times: number
}

export const UPSTREAM: RepoConfig = { worker: 'backroom', database: 'backroom', databaseId: null }

const said = (args: string[]) => args.join(' ')
export const isWrite = (args: string[]) =>
  ['d1 create', 'd1 migrations', 'deploy ', 'secret bulk'].some((write) => `${said(args)} `.startsWith(write)) || (args[1] === 'execute' && !(args[args.indexOf('--command') + 1] ?? '').startsWith('SELECT'))

/** Text long enough to be a key, different for each number. */
export const keyNumbered = (n: number) => `random-${n}-${'k'.repeat(32)}`

/**
 * One Cloudflare account, answering Wrangler's commands from the shapes its
 * source prints and binding Workers the way `wrangler deploy` does: to the
 * database id in the built configuration, else by keeping a binding whose
 * database has the configured name, else to the database of that name.
 * `serve` stands in for a request to a copy, with the Worker's own rule.
 */
export function fakeCloudflare(options: { loggedIn?: boolean; accounts?: Array<{ id: string; name: string }> } = {}) {
  const databases: FakeDatabase[] = []
  const workers: Record<string, FakeWorker> = {}
  const calls: string[][] = []
  const faults: Fault[] = []
  const hidden = new Set<string>()
  const refusedReads: Array<(args: string[]) => boolean> = []
  const REFUSED = failed('A request to the Cloudflare API (/accounts/acc-1/...) failed.\n\n  Authentication error [code: 10000]')
  let files: Record<string, Record<string, string>> = {}
  let built: Record<string, string> | null = null
  let made = 0
  let keys = 0

  const find = (reference: string) => databases.find((each) => each.id === reference || each.name === reference)
  const named = (args: string[]) => args[args.indexOf('--name') + 1] ?? ''
  const rows = (results: unknown[]) => ok(JSON.stringify([{ results, success: true, meta: {} }], null, 2))

  function create(name: string, state: Partial<FakeDatabase> = {}): FakeDatabase {
    const database: FakeDatabase = { id: `0000-${++made}-${name}`, name, tables: 'none', owner: null, fingerprint: null, businesses: 0, migrated: 0, ...state }
    databases.push(database)
    return database
  }

  function execute(args: string[]): RunResult {
    const database = find(args[2] ?? '')
    const sql = args[args.indexOf('--command') + 1] ?? ''
    if (!database) return failed(`Couldn't find a D1 DB with name or binding '${args[2]}' in your config or the API.`)
    if (sql.startsWith('SELECT name FROM sqlite_master')) {
      const tables = { none: ['d1_migrations'], backroom: ['d1_migrations', 'business', 'person', 'deployment', 'database_owner', 'sqlite_sequence'], foreign: ['invoices', 'customers'] }[database.tables]
      return rows((database.migrated === 0 && database.tables === 'none' ? [] : tables).map((name) => ({ name })))
    }
    if (database.tables !== 'backroom') return failed('no such table: SQLITE_ERROR')
    if (sql.startsWith('SELECT (SELECT count(*) FROM business)')) return rows([{ businesses: database.businesses, fingerprint: database.fingerprint, owner: database.owner }])
    if (sql === 'SELECT worker FROM database_owner WHERE id = 1') return rows(database.owner ? [{ worker: database.owner }] : [])
    const owner = sql.match(/^INSERT INTO database_owner \(id, worker\) VALUES \(1, '([a-z0-9-]+)'\) ON CONFLICT \(id\) DO NOTHING$/)?.[1]
    if (owner) {
      database.owner ??= owner
      return ok('Executed 1 command')
    }
    const fingerprint = sql.match(/^INSERT INTO deployment \(id, fingerprint\) VALUES \(1, '([0-9a-f]{64})'\) ON CONFLICT \(id\) DO UPDATE/)?.[1]
    if (fingerprint) {
      database.fingerprint = fingerprint
      return ok('Executed 1 command')
    }
    throw new Error(`Unexpected SQL: ${sql}`)
  }

  function run(args: string[]): RunResult {
    const command = args.slice(0, 2).join(' ')
    if (command === 'whoami --json') {
      return options.loggedIn === false ? { code: 1, output: '{"loggedIn": false}' } : ok(JSON.stringify({ loggedIn: true, accounts: options.accounts ?? [{ id: 'acc-1', name: 'Example Shop' }] }))
    }
    if (command === 'secret list') {
      const worker = workers[named(args)]
      if (!worker) return failed(`Worker "${named(args)}" not found.\n\nIf this is a new Worker, run \`wrangler deploy\` first to create it.`)
      return ok(JSON.stringify(Object.keys(worker.secrets).map((name) => ({ name, type: 'secret_text' }))))
    }
    if (command === 'd1 list') return ok(JSON.stringify(databases.map(({ id, name }) => ({ uuid: id, name, created_at: '2031-06-02T14:05:00.000Z', version: 'production' })), null, 2))
    if (command === 'deployments status') {
      const worker = workers[named(args)]
      if (!worker) return failed('A request to the Cloudflare API failed.\n  This Worker does not exist on your account. [code: 10007]')
      if (hidden.has(named(args))) return failed('fetch failed')
      if (worker.deploys === 0) return failed(`The Worker ${named(args)} has no deployments.`)
      return ok(JSON.stringify({ id: 'deployment-1', source: 'wrangler', strategy: 'percentage', versions: [{ version_id: `version-${named(args)}-${worker.deploys}`, percentage: 100 }] }, null, 2))
    }
    if (command === 'versions view') {
      const worker = workers[named(args)]
      if (!worker || hidden.has(named(args))) return failed('A request to the Cloudflare API failed.')
      const bindings = [...(worker.database ? [{ type: 'd1', name: 'DB', id: worker.database }] : []), { type: 'assets', name: 'ASSETS' }, ...Object.keys(worker.secrets).map((name) => ({ type: 'secret_text', name }))]
      return ok(JSON.stringify({ id: args[2], number: worker.deploys, resources: { bindings, script: { handlers: ['fetch', 'scheduled'] } } }, null, 2))
    }
    if (command === 'd1 execute') return execute(args)
    if (command === 'd1 create') {
      if (find(args[2] ?? '')) return failed('A database with that name already exists [code: 7502]')
      create(args[2] ?? '')
      return ok('Created')
    }
    if (command === 'd1 migrations') {
      if (!built || built.BACKROOM_DATABASE !== args[3]) throw new Error(`Migrations for ${args[3]} without a build that names it`)
      const database = find(built.BACKROOM_DATABASE_ID || args[3] || '')
      if (!database) return failed(`Couldn't find a D1 DB named '${args[3]}' (bound as 'DB') in the API.`)
      if (database.tables === 'none') database.tables = 'backroom'
      database.migrated += 1
      return ok('Migrations applied')
    }
    if (command === 'secret bulk') {
      const worker = workers[named(args)]
      if (!worker) return failed('Worker not found')
      Object.assign(worker.secrets, files[args[2] ?? ''])
      return ok('Finished processing secrets')
    }
    if (args[0] === 'deploy') {
      const name = named(args)
      if (!built || built.BACKROOM_NAME !== name) throw new Error(`Deploy of ${name} without a build for it`)
      const file = args.includes('--secrets-file') ? args[args.indexOf('--secrets-file') + 1] : undefined
      const kept = workers[name] && find(workers[name].database)?.name === built.BACKROOM_DATABASE ? workers[name].database : undefined
      const database = built.BACKROOM_DATABASE_ID || kept || (find(built.BACKROOM_DATABASE ?? '') ?? create(built.BACKROOM_DATABASE ?? '')).id
      const worker = (workers[name] ??= { secrets: {}, database, deploys: 0 })
      worker.database = database
      Object.assign(worker.secrets, file ? files[file] : {})
      worker.deploys += 1
      return ok(`Uploaded ${name}\nDeployed ${name} triggers\n  https://${name}.shop-name.workers.dev\n  schedule: * * * * *`)
    }
    throw new Error(`Unexpected wrangler ${said(args)}`)
  }

  return {
    databases,
    workers,
    calls,
    database: (name: string) => {
      const database = databases.find((each) => each.name === name)
      if (!database) throw new Error(`No database called ${name}`)
      return database
    },
    create,
    async wrangler(args: string[]): Promise<RunResult> {
      calls.push(args)
      if (refusedReads.some((when) => when(args))) return REFUSED
      const fault = faults.find((each) => each.times > 0 && each.when(args))
      if (!fault) return run(args)
      fault.times -= 1
      const instead = fault.act()
      if (!instead) return run(args)
      if (fault.lands) run(args)
      return instead
    },
    async build(env: Record<string, string>): Promise<RunResult> {
      built = env
      return ok('built')
    },
    builtFor: () => built,
    async writeSecretsFile(values: Record<string, string>) {
      const file = `secrets-${Object.keys(files).length}.json`
      files = { ...files, [file]: values }
      return { file, remove: async () => void delete files[file] }
    },
    files: () => files,
    randomKey: () => keyNumbered(++keys),
    keysMade: () => keys,
    writes: () => calls.filter(isWrite),
    /** The next matching command fails; with `lands`, after taking effect. */
    fail(when: (args: string[]) => boolean, fault: { lands?: boolean; times?: number; output?: string } = {}) {
      faults.push({ when, act: () => failed(fault.output ?? 'fetch failed'), lands: fault.lands ?? false, times: fault.times ?? 1 })
    },
    /** Runs something just before the next matching command, which then goes ahead unless this returns or throws. */
    before(when: (args: string[]) => boolean, act: () => RunResult | void) {
      faults.push({ when, act, lands: false, times: 1 })
    },
    /** Cloudflare will not show this Worker's deployment or bindings, as with a token that may not read them. */
    hideBinding: (name: string) => void hidden.add(name),
    showBinding: (name: string) => void hidden.delete(name),
    /** Cloudflare refuses the token for every matching command, with its permission code. */
    refuse: (when: (args: string[]) => boolean) => void refusedReads.push(when),
    /** A Worker Cloudflare made before the first build: its secrets set, nothing deployed, or a placeholder version with no database. */
    madeByButton(name: string, placeholderVersion = false): FakeWorker {
      workers[name] = { secrets: { OWNER_EMAIL: 'owner@example.com', GOOGLE_CLIENT_ID: 'client-id', GOOGLE_CLIENT_SECRET: 'client-secret', SESSION_KEY: keyNumbered(++keys), TOKEN_KEY: keyNumbered(++keys) }, database: '', deploys: placeholderVersion ? 1 : 0 }
      return workers[name]
    },
    /** A copy that is set up, opened and in use, as setup and a first sign-in leave it. */
    async copy(name: string, database = name): Promise<{ worker: FakeWorker; database: FakeDatabase }> {
      const secrets = { OWNER_EMAIL: 'owner@example.com', GOOGLE_CLIENT_ID: 'client-id', GOOGLE_CLIENT_SECRET: 'client-secret', SESSION_KEY: keyNumbered(++keys), TOKEN_KEY: keyNumbered(++keys) }
      const fresh = create(database, { tables: 'backroom', owner: name, fingerprint: await deploymentFingerprint(secrets.SESSION_KEY), businesses: 1, migrated: 1 })
      workers[name] = { secrets, database: fresh.id, deploys: 1 }
      return { worker: workers[name], database: fresh }
    },
    /** A request to the copy: the first Worker to ask claims an unclaimed database, and any other key is refused. */
    async serve(name: string): Promise<'served' | 'refused' | 'not_configured' | 'not_migrated'> {
      const worker = workers[name]
      const database = worker && find(worker.database)
      if (!worker || !database) throw new Error(`No copy called ${name}`)
      if (configurationProblem(worker.secrets)) return 'not_configured'
      if (database.tables !== 'backroom') return 'not_migrated'
      const fingerprint = await deploymentFingerprint(worker.secrets.SESSION_KEY ?? '')
      database.fingerprint ??= fingerprint
      return database.fingerprint === fingerprint ? 'served' : 'refused'
    },
    snapshot: () => JSON.stringify({ databases, workers }),
  }
}

export type FakeCloudflare = ReturnType<typeof fakeCloudflare>

export const matches = (text: string) => (args: string[]) => said(args).includes(text)
