/**
 * Which database a copy of Backroom uses, and whether that database is the
 * copy's own. `npm run setup`, `npm run deploy` and `npm run rehearse` all
 * ask here, so no script ever takes a person's word for it.
 *
 * Two facts decide, and both are read, not typed:
 *
 * - Which database: for a Worker that exists, the D1 binding of the version
 *   Cloudflare is serving. If that cannot be read, the database id in this
 *   folder's wrangler.jsonc when it names the same Worker, as the Deploy to
 *   Cloudflare button writes it. Last, `--database`, which is then held to
 *   the stricter rule below. For a Worker that does not exist yet, a
 *   database of the copy's own name.
 * - Whose database: the name in the database's own `database_owner` table,
 *   which these scripts write when they first set a copy up on it.
 *
 * A database marked for another copy, or in use and not marked, or holding
 * some other app's tables, stops the run before anything is changed.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { repoRoot, type RunResult } from './run.ts'

export class Stop extends Error {}

export type Wrangler = (args: string[]) => Promise<RunResult>

/** Cloudflare's rule for a Worker name, which is also part of its workers.dev address: lowercase letters, digits and inner dashes, at most 63. */
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
export const NAME_RULE = 'Use 1 to 63 lowercase letters, numbers and dashes, starting and ending with a letter or number, such as corner-shop.'

export function deploymentName(value: string): string | null {
  return NAME.test(value) ? value : null
}

/** Reads the JSON a Wrangler command printed, from the first line that opens it, since warnings may come first. */
export function parseJson<Value>(text: string): Value | null {
  const start = text.search(/^[ \t]*[[{]/m)
  if (start === -1) return null
  try {
    return JSON.parse(text.slice(start)) as Value
  } catch {
    return null
  }
}

/** The end of what Wrangler printed, under the plain-words message, so the detail is there without burying the advice. */
export function tail(output: string): string {
  const lines = output.trim().split(/\r?\n/).slice(-12)
  return output.trim() === '' ? '' : `\n\nWhat Wrangler said:\n${lines.map((line) => `  ${line}`).join('\n')}`
}

/** The secrets every copy of Backroom has. A Worker with none of them is some other app. */
export const BACKROOM_SECRETS = ['OWNER_EMAIL', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SESSION_KEY', 'TOKEN_KEY'] as const

const workerMissing = (output: string, name: string) => new RegExp(`Worker "${name}"[^\\n]* not found`).test(output) || /\b10007\b/.test(output)

export interface RepoConfig {
  worker: string
  database: string
  /** Set in the repository the Deploy to Cloudflare button made; the original leaves it out. */
  databaseId: string | null
}

/** JSON with comments and trailing commas, as Wrangler accepts it, turned into JSON. Strings are left alone. */
function stripJsonc(text: string): string {
  const withoutComments = text.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, quoted: string | undefined) => quoted ?? '')
  return withoutComments.replace(/("(?:[^"\\]|\\.)*")|,(\s*[}\]])/g, (_, quoted: string | undefined, close: string | undefined) => quoted ?? close ?? '')
}

export function parseRepoConfig(text: string): RepoConfig {
  const config = JSON.parse(stripJsonc(text)) as { name?: string; d1_databases?: Array<{ binding?: string; database_name?: string; database_id?: string }> }
  const database = config.d1_databases?.find((each) => each.binding === 'DB')
  if (!config.name || !database) throw new Stop('wrangler.jsonc in this folder has no Worker name or no D1 binding called DB, so it is not a Backroom configuration. Nothing was changed.')
  return { worker: config.name, database: database.database_name ?? config.name, databaseId: database.database_id || null }
}

export async function readRepoConfig(file = path.join(repoRoot, 'wrangler.jsonc')): Promise<RepoConfig> {
  return parseRepoConfig(await readFile(file, 'utf8'))
}

/** What a database holds, as far as it matters for whose it is. Nothing else is read from it. */
export interface DatabaseState {
  /** `none`: no tables but D1's own. `backroom`: Backroom's tables. `foreign`: some other app's. */
  tables: 'none' | 'backroom' | 'foreign'
  /** The copy the database is marked for, or null. */
  owner: string | null
  /** The fingerprint of the SESSION_KEY it is bound to, or null when no copy has served it. */
  fingerprint: string | null
  businesses: number
}

const ABSENT: DatabaseState = { tables: 'none', owner: null, fingerprint: null, businesses: 0 }

type Rows<Row> = Array<{ results?: Row[] }>

async function readDatabase(wrangler: Wrangler, reference: string, called: string): Promise<DatabaseState> {
  const query = (sql: string) => wrangler(['d1', 'execute', reference, '--remote', '--json', '--command', sql])
  const unreadable = (output: string) => new Stop(`Cloudflare did not let the scripts read the database called ${called}, so they cannot tell whose it is. Nothing was changed. Check your internet connection and run it again.${tail(output)}`)

  const listed = await query("SELECT name FROM sqlite_master WHERE type = 'table'")
  const tables = listed.code === 0 ? parseJson<Rows<{ name?: string }>>(listed.output)?.[0]?.results?.map((row) => row.name ?? '') : undefined
  if (!tables) throw unreadable(listed.output)
  const own = tables.filter((name) => name !== 'd1_migrations' && !name.startsWith('sqlite_') && !name.startsWith('_cf_'))
  if (own.length === 0) return ABSENT
  if (!own.includes('business')) return { ...ABSENT, tables: 'foreign' }

  const columns = [
    '(SELECT count(*) FROM business) AS businesses',
    own.includes('deployment') ? '(SELECT fingerprint FROM deployment WHERE id = 1) AS fingerprint' : 'NULL AS fingerprint',
    own.includes('database_owner') ? '(SELECT worker FROM database_owner WHERE id = 1) AS owner' : 'NULL AS owner',
  ]
  const read = await query(`SELECT ${columns.join(', ')}`)
  const row = read.code === 0 ? parseJson<Rows<{ businesses?: number; fingerprint?: string | null; owner?: string | null }>>(read.output)?.[0]?.results?.[0] : undefined
  if (!row || typeof row.businesses !== 'number') throw unreadable(read.output)
  return { tables: 'backroom', owner: row.owner ?? null, fingerprint: row.fingerprint ?? null, businesses: row.businesses }
}

type Live = { database: string } | { unreadable: string; output: string }

/**
 * The id of the D1 database bound as DB in what Cloudflare is serving for
 * this Worker. `deployments status` names the versions that take traffic and
 * `versions view` prints each one's bindings; any answer that is not exactly
 * one database is unreadable, never a guess.
 */
async function liveBinding(wrangler: Wrangler, name: string): Promise<Live> {
  const status = await wrangler(['deployments', 'status', '--name', name, '--json'])
  const versions = status.code === 0 ? parseJson<{ versions?: Array<{ version_id?: string }> }>(status.output)?.versions : undefined
  if (!Array.isArray(versions) || versions.length === 0) return { unreadable: `Cloudflare did not say which version of ${name} is live.`, output: status.output }
  const ids = new Set<string>()
  for (const { version_id: version } of versions) {
    if (!version) return { unreadable: `Cloudflare did not say which version of ${name} is live.`, output: status.output }
    const view = await wrangler(['versions', 'view', version, '--name', name, '--json'])
    const bindings = view.code === 0 ? parseJson<{ resources?: { bindings?: Array<{ type?: string; name?: string; id?: string }> } }>(view.output)?.resources?.bindings : undefined
    if (!Array.isArray(bindings)) return { unreadable: `Cloudflare did not list the bindings of ${name}.`, output: view.output }
    const bound = bindings.filter((binding) => binding.type === 'd1' && binding.name === 'DB')
    const id = bound.length === 1 ? bound[0]?.id : undefined
    if (!id) return { unreadable: `The live version of ${name} does not have exactly one D1 database bound as DB.`, output: '' }
    ids.add(id)
  }
  const [id, ...others] = ids
  if (!id || others.length > 0) return { unreadable: `The live versions of ${name} are bound to different databases.`, output: '' }
  return { database: id }
}

export type Source = 'binding' | 'config' | 'flag' | 'new'

export const SOURCE_SAID: Record<Source, string> = {
  binding: 'read from its live binding in Cloudflare',
  config: 'read from wrangler.jsonc in this folder',
  flag: 'given with --database',
  new: 'a new copy',
}

export interface ResolvedCopy {
  name: string
  /** The secrets the Worker has, or null when there is no Worker of this name yet. */
  secrets: Set<string> | null
  /** `id` is null when no database of this name exists yet. */
  database: { name: string; id: string | null }
  source: Source
  state: DatabaseState
}

/** Where to look in Cloudflare when the scripts cannot read which database a Worker uses. */
export function dashboardSteps(name: string, command: string): string {
  return `To find it yourself: in the Cloudflare dashboard open Workers & Pages, select ${name}, then Bindings (under Settings on some accounts). The D1 database listed for the binding called DB is the one ${name} uses. Then run: ${command} --database <that-database-name>`
}

/** Why this copy may not use this database, or null when it may. */
function refusal(copy: ResolvedCopy): string | null {
  const { name, state, database } = copy
  const called = `The database called ${database.name}`
  const inUse = state.fingerprint !== null || state.businesses > 0
  if (state.tables === 'foreign') return `${called} holds tables that are not Backroom's, so it belongs to some other app.`
  if (state.owner !== null && state.owner !== name) return `${called} is marked as belonging to the copy called ${state.owner}, not ${name}.`
  if (copy.secrets === null) return inUse ? `${called} already exists and a copy of Backroom has used it${state.businesses > 0 ? ': it holds a business' : ''}. A new copy never takes over a database that is in use.` : null
  if (state.owner === name) return null
  if (inUse) return `${called} is in use but is not marked as ${name}'s, so the scripts cannot tell that it is ${name}'s own. docs/deploy.md, "Marking a database by hand", says how to check and mark it.`
  if (copy.source === 'flag') return `${called} is empty and not marked as ${name}'s, and Cloudflare did not say which database ${name} is bound to, so the scripts cannot tell that it is ${name}'s own.`
  return null
}

export interface ResolveInput {
  name: string
  /** From --database. Never needed when Cloudflare can be read; checked against it when it can. */
  database?: string
  config: RepoConfig
  /** The command being run, for the messages that say how to run it again. */
  command: string
  /** Set when only Cloudflare's own answer will do: what to say when the live binding cannot be read. */
  liveOnly?: string
}

/**
 * Finds the copy's Worker and database and checks the database is the copy's
 * own. Only reads. Throws `Stop`, with what to do, on anything it cannot
 * prove; the caller has changed nothing by then.
 */
export async function resolveCopy(wrangler: Wrangler, input: ResolveInput): Promise<ResolvedCopy> {
  const { name, config, command } = input
  const again = `Nothing was changed. Check your internet connection, run npx wrangler whoami to check you are signed in to the right account, then run ${command} again.`

  const listed = await wrangler(['secret', 'list', '--name', name, '--format', 'json'])
  let secrets: Set<string> | null
  if (listed.code === 0) {
    const read = parseJson<Array<{ name: string }>>(listed.output)
    if (!Array.isArray(read)) throw new Stop(`Cloudflare answered, but the scripts could not read which secrets ${name} has. ${again}${tail(listed.output)}`)
    secrets = new Set(read.map((secret) => secret.name))
    if (!BACKROOM_SECRETS.some((secret) => secrets?.has(secret))) {
      throw new Stop(`A Worker called ${name} is on this account, but it has none of Backroom's settings, so it is some other app. Nothing was changed. Choose another name: npm run setup -- --name <another-name>`)
    }
  } else if (workerMissing(listed.output, name)) secrets = null
  else throw new Stop(`Cloudflare did not say whether a Worker called ${name} exists, or which secrets it has. ${again}${tail(listed.output)}`)

  const list = await wrangler(['d1', 'list', '--json'])
  const databases = list.code === 0 ? parseJson<Array<{ name: string; uuid: string }>>(list.output) : null
  if (!Array.isArray(databases)) throw new Stop(`Could not list the databases on your Cloudflare account. ${again}${tail(list.output)}`)
  const byId = (id: string) => databases.find((each) => each.uuid === id)
  const byName = (called: string) => databases.find((each) => each.name === called)
  const ownConfig = config.worker === name && config.databaseId ? config.databaseId : null

  let database: ResolvedCopy['database']
  let source: Source
  if (secrets === null) {
    const wanted = config.worker === name ? config.database : name
    if (input.database !== undefined) {
      throw new Stop(`There is no copy called ${name} yet, and --database is only for a copy that already exists. A new copy gets a database of its own, called ${wanted}. Nothing was changed. Run ${command} without --database.`)
    }
    const found = ownConfig ? byId(ownConfig) : byName(wanted)
    if (ownConfig && !found) throw new Stop(`wrangler.jsonc in this folder gives ${name} a database id that is not on this Cloudflare account. ${again}`)
    database = found ? { name: found.name, id: found.uuid } : { name: wanted, id: null }
    source = 'new'
  } else {
    const live = await liveBinding(wrangler, name)
    if ('database' in live) {
      const found = byId(live.database)
      if (!found) throw new Stop(`${name} is bound to a database that is not listed on this Cloudflare account. ${again}`)
      if (input.database !== undefined && input.database !== found.name) {
        throw new Stop(`Cloudflare says ${name} uses the database called ${found.name}, not ${input.database}. Nothing was changed. Leave --database out: the scripts read it from Cloudflare.`)
      }
      if (ownConfig && ownConfig !== found.uuid) {
        throw new Stop(`Cloudflare says ${name} uses the database called ${found.name}, but wrangler.jsonc in this folder gives ${name} another database id. Nothing was changed. Put wrangler.jsonc back as the Deploy to Cloudflare button wrote it, or remove its database_id line, then run ${command} again.`)
      }
      database = { name: found.name, id: found.uuid }
      source = 'binding'
    } else if (input.liveOnly) {
      throw new Stop(`${live.unreadable} ${input.liveOnly}${tail(live.output)}`)
    } else if (ownConfig) {
      const found = byId(ownConfig)
      if (!found) throw new Stop(`wrangler.jsonc in this folder gives ${name} a database id that is not on this Cloudflare account. ${again}`)
      if (input.database !== undefined && input.database !== found.name) throw new Stop(`wrangler.jsonc in this folder gives ${name} the database called ${found.name}, not ${input.database}. Nothing was changed.`)
      database = { name: found.name, id: found.uuid }
      source = 'config'
    } else if (input.database !== undefined) {
      const found = byName(input.database)
      if (!found) throw new Stop(`There is no database called ${input.database} on this Cloudflare account. Nothing was changed. ${dashboardSteps(name, command)}`)
      database = { name: found.name, id: found.uuid }
      source = 'flag'
    } else {
      throw new Stop(`A Worker called ${name} exists, but the scripts could not read which database it uses, and they never guess. ${live.unreadable} Nothing was changed. ${dashboardSteps(name, command)}${tail(live.output)}`)
    }
  }

  const state = database.id === null ? ABSENT : await readDatabase(wrangler, database.id, database.name)
  const copy: ResolvedCopy = { name, secrets, database, source, state }
  const refused = refusal(copy)
  if (refused) {
    const advice =
      secrets === null
        ? `Give the new copy another name, and it gets a database of its own: npm run setup -- --name <another-name>`
        : `If ${name} was just made and pointed at another copy's database, see docs/deploy.md, "A second copy on the same account".`
    throw new Stop(`${refused} Nothing was changed. ${advice}`)
  }
  return copy
}

const MARK = (name: string) => `INSERT INTO database_owner (id, worker) VALUES (1, '${name}') ON CONFLICT (id) DO NOTHING`

/**
 * Marks a migrated database as this copy's, unless it already is, and reads
 * the mark back. The insert never replaces a mark, so of two setups racing
 * for one empty database exactly one goes on to deploy.
 */
export async function markDatabase(wrangler: Wrangler, copy: ResolvedCopy): Promise<void> {
  if (copy.state.owner === copy.name) return
  if (!deploymentName(copy.name)) throw new Error('A copy name is lowercase letters, numbers and dashes')
  const reference = copy.database.id ?? copy.database.name
  const marked = await wrangler(['d1', 'execute', reference, '--remote', '--command', MARK(copy.name)])
  const read = marked.code === 0 ? await wrangler(['d1', 'execute', reference, '--remote', '--json', '--command', 'SELECT worker FROM database_owner WHERE id = 1']) : marked
  const owner = read.code === 0 ? parseJson<Rows<{ worker?: string }>>(read.output)?.[0]?.results?.[0]?.worker : undefined
  if (owner !== copy.name) {
    throw new Stop(
      owner
        ? `The database called ${copy.database.name} was marked for the copy called ${owner} while this ran, so ${copy.name} was not deployed on it. Its tables are up to date; nothing else was changed.`
        : `The database called ${copy.database.name} could not be marked as ${copy.name}'s, so nothing was deployed. Its tables are up to date; nothing else was changed. Run it again.${tail(read.output)}`,
    )
  }
}

/** What the build is told, so the Worker it packages is bound to exactly the database that was checked. */
export function buildEnv(copy: Pick<ResolvedCopy, 'name' | 'database'>): Record<string, string> {
  return { BACKROOM_NAME: copy.name, BACKROOM_DATABASE: copy.database.name, BACKROOM_DATABASE_ID: copy.database.id ?? '' }
}

interface BuiltD1 {
  binding: string
  database_name?: string
  database_id?: string
}

/**
 * The D1 bindings of a build for a named copy. An id from wrangler.jsonc is
 * dropped unless the build was told one: it belongs to the copy that file
 * names, and a build for any other copy that kept it would bind that copy to
 * the first one's database.
 */
export function copyBindings<Binding extends BuiltD1>(bindings: Binding[], env: Record<string, string | undefined>): Binding[] {
  if (!env.BACKROOM_NAME) return bindings
  return bindings.map((binding) => {
    const { database_id: _, ...rest } = binding
    return { ...rest, database_name: env.BACKROOM_DATABASE || env.BACKROOM_NAME, ...(env.BACKROOM_DATABASE_ID ? { database_id: env.BACKROOM_DATABASE_ID } : {}) } as Binding
  })
}
