/**
 * Sets up a Backroom on your own Cloudflare account from a clone of the
 * repository: checks what it needs, looks at what is already there, asks
 * once for what only you know, builds, makes the database if it is missing,
 * applies the migrations and deploys, then prints the address and what to do
 * next.
 *
 *   npm run setup                              asks for a name, `backroom` if you just press Enter
 *   npm run setup -- --name corner-shop        a copy called corner-shop, with a database of the same name
 *   npm run setup -- --dry-run                 lists every step and touches nothing
 *
 * The name is the Worker's and the database's. Running setup again with the
 * same name updates that copy after asking; another name makes a separate
 * copy and never touches the first. The name only ever travels on the
 * command line and into the build in `dist/`: no tracked file changes.
 *
 * It reads everything it needs before it changes anything, and it makes a
 * random key only when Cloudflare has said that key is not set: the Worker
 * does not exist yet, or its list of secrets came back without it. Anything
 * else stops the run. A key that is set is never replaced, so a second run
 * keeps everyone signed in and the Calendar connection working.
 *
 * Before any change it prints the Cloudflare account and asks to go on. It
 * refuses a Worker of the name that is some other app, and asks before using
 * a database that exists with no Worker of its name; that question has no
 * flag and is never asked of a build with nobody at a terminal.
 *
 * Answers can come from flags instead of prompts: --owner-email,
 * --google-client-id, --google-client-secret, and --yes to update an
 * existing copy and use the account without asking.
 *
 *   npm run setup -- --name <name> --new-session-key
 *
 * replaces the copy's SESSION_KEY on purpose and binds its database to the
 * new key, after the person types the copy's name.
 *
 * --database <database> names the copy's database when it differs from the
 * Worker's name, as it may for a copy made with the Deploy button.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { deploymentFingerprint, rebindStatement, RELEASE_STATEMENT } from '../src/shared/fingerprint.ts'
import { recordCopy, type Copy } from './lib/copies.ts'
import { flag, repoRoot, vite, wrangler, type RunResult } from './lib/run.ts'

export const DEFAULT_NAME = 'backroom'
const MIN_NODE = 24

/** The secrets a deployment needs, in the order they are asked for. The random ones are made, never asked. */
export const SECRETS = [
  { name: 'OWNER_EMAIL', flag: 'owner-email', question: 'The Google account email of the business owner. Only this account can run the first-time setup in the app' },
  { name: 'GOOGLE_CLIENT_ID', flag: 'google-client-id', question: 'The OAuth client ID from your Google Cloud project (docs/google-setup.md shows where to find it)' },
  { name: 'GOOGLE_CLIENT_SECRET', flag: 'google-client-secret', question: 'The OAuth client secret that belongs to that client ID' },
  { name: 'SESSION_KEY', random: true },
  { name: 'TOKEN_KEY', random: true },
] as const

/** Everything the script does to the outside world, so a test can stand in for Cloudflare. */
export interface SetupWorld {
  wrangler(args: string[]): Promise<RunResult>
  /** Builds the app for the copy with this name and the database it uses. */
  build(name: string, database: string): Promise<RunResult>
  /** The Worker configuration the last build wrote, which carries the name. `wrangler deploy` finds it on its own; the D1 commands need it named. */
  builtConfig(): Promise<string | null>
  ask(question: string): Promise<string>
  writeSecretsFile(values: Record<string, string>): Promise<{ file: string; remove: () => Promise<void> }>
  randomKey(): string
  /** False when nobody is at a terminal to answer, as in a build: every question that guards data then stops the run. */
  interactive: boolean
  /** CLOUDFLARE_ACCOUNT_ID, which picks the account when the sign-in reaches more than one. */
  accountId: string | null
  /** Notes in git-ignored local state that a copy with this name was set up from this clone, so `npm run deploy` can ask which. */
  recordCopy(copy: Copy): Promise<void>
  nodeMajor: number
  hasPackages: boolean
  log(line: string): void
}

export interface SetupOptions {
  dryRun: boolean
  /** From --name. Asked for when missing, except on a dry run. */
  name?: string
  /** From --database: the database the copy uses, when its name differs from the Worker's, as a button copy's may. */
  database?: string
  /** From --yes: update an existing copy without asking. It never answers for adopting a database or for --new-session-key. */
  yes: boolean
  /** From --new-session-key: make a new SESSION_KEY for an existing copy and bind its database to it. */
  newSessionKey?: boolean
  answers: Partial<Record<string, string>>
}

export class Stop extends Error {}

const STEPS = [
  'Check Node.js',
  'Check the packages are installed',
  'Choose the name of this copy',
  'Check which Cloudflare account you are signed in to',
  'Look for a Worker with this name, and the secrets it has',
  'Look for the database with this name',
  'Ask for what only you know',
  'Make the random keys the Worker does not have',
  'Build the app',
  'Make the database if it is missing',
  'Apply the database migrations',
  'Deploy, sending only the secrets that are new',
  'Print the address and the next steps',
] as const

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** Cloudflare's rule for a Worker name, which is also part of its workers.dev address: lowercase letters, digits and inner dashes, at most 63. */
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const NAME_RULE = 'Use 1 to 63 lowercase letters, numbers and dashes, starting and ending with a letter or number, such as corner-shop.'

export function deploymentName(value: string): string | null {
  return NAME.test(value) ? value : null
}

function parseJson<Value>(text: string): Value | null {
  const start = text.search(/[[{]/)
  if (start === -1) return null
  try {
    return JSON.parse(text.slice(start)) as Value
  } catch {
    return null
  }
}

/** The end of what Wrangler printed, under the plain-words message, so the detail is there without burying the advice. */
function tail(output: string): string {
  const lines = output.trim().split(/\r?\n/).slice(-12)
  return lines.length === 0 ? '' : `\n\nWhat Wrangler said:\n${lines.map((line) => `  ${line}`).join('\n')}`
}

const workerMissing = (output: string, name: string) => new RegExp(`Worker "${name}"[^\\n]* not found`).test(output) || /\b10007\b/.test(output)

/** Asks a question that guards data. Only a yes goes on; with nobody at a terminal it stops, and no flag answers it. */
async function askToGoOn(world: SetupWorld, question: string, stopped: string): Promise<void> {
  if (!world.interactive) throw new Stop(`${stopped} (Setup asks this only of a person at a terminal.)`)
  const answer = (await world.ask(question)).trim().toLowerCase()
  if (answer !== 'y' && answer !== 'yes') throw new Stop(stopped)
}

/** Prints the account setup is about to change and, at a terminal, asks to go on. */
async function confirmAccount(world: SetupWorld, options: SetupOptions, again: string): Promise<string> {
  const whoami = await world.wrangler(['whoami', '--json'])
  const user = parseJson<{ loggedIn?: boolean; accounts?: Array<{ id: string; name: string }> }>(whoami.output)
  if (whoami.code !== 0 || !user?.loggedIn) throw new Stop(`Sign in to Cloudflare first with: npx wrangler login. Then run ${again} again.`)
  const accounts = user.accounts ?? []
  const account = accounts.length === 1 ? accounts[0] : accounts.find((each) => each.id === world.accountId)
  if (!account) {
    throw new Stop(
      `Your Cloudflare sign-in reaches ${accounts.length} accounts: ${accounts.map((each) => `${each.name} (${each.id})`).join(', ')}. Set CLOUDFLARE_ACCOUNT_ID to the one this copy belongs in, then run ${again} again. Nothing was changed.`,
    )
  }
  const label = `${account.name} (${account.id})`
  world.log(`   Cloudflare account: ${label}`)
  if (world.interactive && !options.yes) await askToGoOn(world, 'Set up Backroom on this account? (y/N): ', 'Nothing was changed. Sign in to the account you mean with npx wrangler login, then run setup again.')
  return label
}

/** A Backroom database has the business table. Stops on any other answer, so setup never migrates some other app's database. */
async function requireBackroomDatabase(world: SetupWorld, database: string): Promise<void> {
  const read = await world.wrangler(['d1', 'execute', database, '--remote', '--json', '--command', 'SELECT count(*) AS businesses FROM business'])
  if (read.code !== 0) {
    throw new Stop(`The database called ${database} has no Backroom tables, or could not be read, so setup will not change it. Nothing was changed.${tail(read.output)}`)
  }
}

/** What a database that no Worker of the same name uses holds, in one sentence, with nothing from inside it. */
async function databaseHolds(world: SetupWorld, name: string): Promise<string> {
  const read = await world.wrangler(['d1', 'execute', name, '--remote', '--json', '--command', 'SELECT count(*) AS businesses FROM business'])
  if (read.code === 0) {
    const count = parseJson<Array<{ results?: Array<{ businesses?: number }> }>>(read.output)?.[0]?.results?.[0]?.businesses
    if (count !== undefined) return count > 0 ? 'It holds a business that was set up already.' : 'It has Backroom tables but no business yet.'
  }
  if (/no such table/i.test(read.output)) return 'It holds no Backroom data.'
  return 'Setup could not read whether it holds data.'
}

/**
 * The one way to move a copy's database to a new key, on purpose. The Worker
 * and the database are named separately, since a copy made with the Deploy
 * button may name them differently. Before anything is written: the Worker
 * must have all of Backroom's secrets, the database must have the deployment
 * table, and the person types the copy's name after seeing both names and the
 * account. Then the database is bound to the new key and the key installed;
 * if the key cannot be installed, the database is put back as it was, so the
 * copy keeps working with its old key. A second deployment of any kind never
 * does this; the Worker only ever claims a database nobody holds.
 */
async function rotateSessionKey(world: SetupWorld, copy: { name: string; database: string | undefined; account: string }): Promise<string> {
  const { name, account } = copy
  const listed = await world.wrangler(['secret', 'list', '--name', name, '--format', 'json'])
  const secrets = listed.code === 0 ? parseJson<Array<{ name: string }>>(listed.output) : null
  if (!Array.isArray(secrets)) throw new Stop(`Cloudflare did not list the secrets of a Worker called ${name}, so there is no key to replace. Nothing was changed.${tail(listed.output)}`)
  const missing = SECRETS.filter((secret) => !secrets.some((each) => each.name === secret.name)).map((secret) => secret.name)
  if (missing.length > 0) throw new Stop(`The Worker called ${name} is missing ${missing.join(', ')}, so it is not a Backroom copy. Nothing was changed.`)

  let database = copy.database
  if (database === undefined) {
    const answer = world.interactive ? (await world.ask(`The database ${name} uses, as named in Cloudflare (press Enter for ${name}): `)).trim() : ''
    database = answer === '' ? name : answer
  }
  if (!deploymentName(database)) throw new Stop(`"${database}" cannot be a database name. ${NAME_RULE}`)
  const again = `npm run setup -- --name ${name} --database ${database} --new-session-key`

  const list = await world.wrangler(['d1', 'list', '--json'])
  const databases = parseJson<Array<{ name: string }>>(list.output)
  if (list.code !== 0 || !Array.isArray(databases) || !databases.some((each) => each.name === database)) {
    throw new Stop(`There is no database called ${database} on this account. If ${name} uses a database with another name, give it with --database <its-database>. Nothing was changed.${tail(list.output)}`)
  }
  const read = await world.wrangler(['d1', 'execute', database, '--remote', '--json', '--command', 'SELECT fingerprint FROM deployment WHERE id = 1'])
  const rows = read.code === 0 ? parseJson<Array<{ results?: Array<{ fingerprint?: string }> }>>(read.output)?.[0]?.results : undefined
  if (!rows) {
    throw new Stop(
      `The database called ${database} has no deployment table, so it is not a Backroom database at this version, or its migrations are not applied yet. Nothing was changed. If it is ${name}'s database, update the copy first (npm run deploy -- --name ${name} --database ${database}), then run this again.${tail(read.output)}`,
    )
  }
  const previous = rows[0]?.fingerprint ?? null

  world.log(`   Copy (Worker): ${name}`)
  world.log(`   Database: ${database}`)
  world.log(`   Cloudflare account: ${account}`)
  world.log(`   This makes a new SESSION_KEY for ${name} and binds ${database} to it. Everyone is signed out, every PIN and shared device stops working until set up again, and Google Calendar must be connected again.`)
  if (!world.interactive) throw new Stop('A new SESSION_KEY is made only for a person at a terminal. Nothing was changed.')
  const typed = (await world.ask(`Type the name of the copy, ${name}, to go on: `)).trim()
  if (typed !== name) throw new Stop(`That was not ${name}. Nothing was changed.`)

  const key = world.randomKey()
  const bound = await world.wrangler(['d1', 'execute', database, '--remote', '--command', rebindStatement(await deploymentFingerprint(key))])
  if (bound.code !== 0) throw new Stop(`The database did not take the new key. Nothing else was changed; ${name} still works with its old key. Run ${again} again.${tail(bound.output)}`)
  const file = await world.writeSecretsFile({ SESSION_KEY: key })
  let installed: RunResult
  try {
    installed = await world.wrangler(['secret', 'bulk', file.file, '--name', name])
  } finally {
    await file.remove()
  }
  if (installed.code !== 0) {
    const restored = await world.wrangler(['d1', 'execute', database, '--remote', '--command', previous ? rebindStatement(previous) : RELEASE_STATEMENT])
    throw new Stop(
      restored.code === 0
        ? `The Worker did not take the new key, so the database was put back as it was and ${name} still works with its old key. Run ${again} again.${tail(installed.output)}`
        : `The Worker did not take the new key, and the database could not be put back, so ${name} refuses every request until this is run again: ${again}${tail(installed.output)}${tail(restored.output)}`,
    )
  }
  world.log(`   ${name} has a new SESSION_KEY and ${database} is bound to it. Sign in again; set PINs, shared devices and Calendar up again.`)
  return ''
}

/** Runs the setup. Returns the deployed address, or null for a dry run. */
export async function setup(world: SetupWorld, options: SetupOptions): Promise<string | null> {
  const step = (index: number, detail?: string) => world.log(`\n${index + 1}. ${STEPS[index]}${detail ? ` (${detail})` : ''}`)

  try {
    if (options.name !== undefined && !deploymentName(options.name)) throw new Stop(`"${options.name}" cannot be a Worker name. ${NAME_RULE}`)
    if (options.database !== undefined && !deploymentName(options.database)) throw new Stop(`"${options.database}" cannot be a database name. ${NAME_RULE}`)

    if (options.dryRun) {
      const name = options.name ?? DEFAULT_NAME
      const database = options.database ?? name
      world.log(`Dry run for a copy called ${name}, with the database ${database}: this lists what setup would do. It runs nothing and contacts nobody.`)
      const lines = [
        `Needs Node.js ${MIN_NODE} or newer. This computer has ${world.nodeMajor}: ${world.nodeMajor >= MIN_NODE ? 'fine' : 'too old'}.`,
        `Needs npm ci to have run: ${world.hasPackages ? 'it has' : 'it has not'}.`,
        `Would use ${name}${options.name ? ', from --name' : `, or ask, with ${DEFAULT_NAME} if you press Enter`}. The Worker is called ${name} and its database ${database} (--database names a database with another name, as a Deploy button copy may have).`,
        'Would run: wrangler whoami --json, print the account it will use, and ask to go on (--yes answers).',
        `Would run: wrangler secret list --name ${name}. A Worker that is not found has no secrets yet; any other failure stops the run before anything changes. If the Worker exists, would ask before updating it.`,
        `Would run: wrangler d1 list --json. If a database called ${database} exists but no Worker does, would read whether it holds a business and ask before using it, with no as the default; --yes does not answer this.`,
        `Would ask for ${SECRETS.filter((secret) => !('random' in secret)).map((secret) => secret.name).join(', ')}, each only if the Worker does not have it.`,
        `Would make ${SECRETS.filter((secret) => 'random' in secret).map((secret) => secret.name).join(' and ')} from 32 random bytes each, only if the Worker does not have it. A key that is set is never replaced.`,
        `Would run: vite build, for the Worker ${name} and the database ${database}`,
        `Would run: wrangler d1 create ${database}, only if there is no database called ${database}.`,
        `Would run: wrangler d1 migrations apply ${database} --remote --config <the configuration the build wrote>`,
        `Would run: wrangler deploy --name ${name} --secrets-file <a temporary file, deleted straight after, and on Ctrl+C>, the file only if there are new secrets.`,
        'Would print the address, the two Google redirect addresses and what to do next.',
      ]
      lines.forEach((line, index) => {
        step(index)
        world.log(`   ${line}`)
      })
      return null
    }

    step(0)
    if (world.nodeMajor < MIN_NODE) throw new Stop(`Backroom needs Node.js ${MIN_NODE} or newer. Install it from nodejs.org, then run npm run setup again.`)

    step(1)
    if (!world.hasPackages) throw new Stop('Run npm ci first, then npm run setup again.')

    step(2)
    let name = options.name ?? null
    while (name === null) {
      const answer = (await world.ask(`Name for this copy of Backroom. It becomes the start of its web address (press Enter for ${DEFAULT_NAME}): `)).trim()
      name = deploymentName(answer === '' ? DEFAULT_NAME : answer)
      if (name === null) world.log(`   ${NAME_RULE}`)
    }
    world.log(`   ${name}`)
    let database = options.database ?? name
    const again = () => `npm run setup -- --name ${name}${database === name ? '' : ` --database ${database}`}`

    step(3)
    const account = await confirmAccount(world, options, again())

    if (options.newSessionKey) return await rotateSessionKey(world, { name, database: options.database, account })

    step(4)
    const listed = await world.wrangler(['secret', 'list', '--name', name, '--format', 'json'])
    let workerExists: boolean
    let existing: Set<string>
    if (listed.code === 0) {
      const secrets = parseJson<Array<{ name: string }>>(listed.output)
      if (!Array.isArray(secrets)) {
        throw new Stop(`Cloudflare answered, but setup could not read which secrets ${name} has. Nothing was changed. Run ${again()} again; if it happens again, update Wrangler with npm ci.${tail(listed.output)}`)
      }
      workerExists = true
      existing = new Set(secrets.map((secret) => secret.name))
      if (!SECRETS.some((secret) => existing.has(secret.name))) {
        throw new Stop(
          `A Worker called ${name} is on this account, but it has none of Backroom's settings, so it is some other app. Nothing was changed. Choose another name with npm run setup -- --name <another-name>.`,
        )
      }
      world.log(`   A Worker called ${name} is already on this account. Already set: ${existing.size === 0 ? 'nothing' : [...existing].join(', ')}. Those are kept as they are.`)
    } else if (workerMissing(listed.output, name)) {
      workerExists = false
      existing = new Set()
      world.log(`   There is no Worker called ${name} yet, so setup will make one.`)
    } else {
      throw new Stop(
        `Cloudflare did not say which secrets ${name} has, so setup cannot tell whether its keys are set. Nothing was changed. Check your internet connection, run npx wrangler whoami to check you are signed in to the right account, then run ${again()} again.${tail(listed.output)}`,
      )
    }

    step(5)
    const list = await world.wrangler(['d1', 'list', '--json'])
    const databases = parseJson<Array<{ name: string }>>(list.output)
    if (list.code !== 0 || !Array.isArray(databases)) {
      throw new Stop(`Could not list the databases on your Cloudflare account. Nothing was changed. Check your internet connection, then run ${again()} again.${tail(list.output)}`)
    }
    const names = databases.map((each) => each.name)
    let databaseExists = names.includes(database)
    if (workerExists && !databaseExists) {
      if (options.database !== undefined || !world.interactive) {
        throw new Stop(
          `A Worker called ${name} exists, but there is no database called ${database}, and setup will not point a working copy at an empty database. Nothing was changed. If it was made with the Deploy to Cloudflare button, pass the database name you chose there: npm run setup -- --name ${name} --database <its-database>.`,
        )
      }
      world.log(`   A Worker called ${name} exists, but no database called ${name}. A copy made with the Deploy to Cloudflare button may use a database with another name.`)
      world.log(`   Databases on this account: ${names.length === 0 ? 'none' : names.join(', ')}`)
      const typed = (await world.ask(`Type the name of the database ${name} uses, or press Enter to stop: `)).trim()
      if (!names.includes(typed)) throw new Stop(`${typed === '' ? 'No database was chosen' : `There is no database called ${typed}`}. Nothing was changed.`)
      database = typed
      databaseExists = true
    }
    if (workerExists && database !== name) await requireBackroomDatabase(world, database)
    if (databaseExists && !workerExists) {
      const holds = await databaseHolds(world, database)
      world.log(`   A database called ${database} is already on this account, but no Worker called ${name} is. ${holds}`)
      world.log('   Using it gives the new copy whatever is in it. If another copy of Backroom uses it, the new copy will be refused and that copy is left as it is.')
      await askToGoOn(world, `Use the database called ${database} for this copy? Type yes to use it (y/N): `, `Nothing was changed. To make a copy with a database of its own, run npm run setup -- --name <another-name>.`)
    }
    world.log(databaseExists ? `   Using the database called ${database}; its data stays.` : `   There is no database called ${database} yet, so setup will make one.`)

    if (workerExists && !options.yes) {
      await askToGoOn(world, `Update the copy called ${name} to this version? Its data, sign-ins and keys stay as they are. (y/N): `, `Nothing was changed. To make a separate copy instead, run npm run setup -- --name <another-name>.`)
    }

    step(6)
    const values: Record<string, string> = {}
    for (const secret of SECRETS) {
      if ('random' in secret || existing.has(secret.name)) continue
      let answer = options.answers[secret.flag]?.trim() ?? ''
      while (answer === '' || (secret.name === 'OWNER_EMAIL' && !EMAIL.test(answer))) {
        if (answer !== '') world.log('   That does not look like an email address. Try again.')
        answer = (await world.ask(`${secret.question}: `)).trim()
      }
      values[secret.name] = answer
    }
    if (Object.keys(values).length === 0) world.log('   Nothing to ask.')

    step(7)
    for (const secret of SECRETS) {
      if (!('random' in secret) || existing.has(secret.name)) continue
      values[secret.name] = world.randomKey()
      world.log(`   Made ${secret.name}.`)
    }

    step(8)
    world.log('   Building. This takes about a minute.')
    const built = await world.build(name, database)
    if (built.code !== 0) throw new Stop(`The build failed, so nothing was sent to Cloudflare. Run npm ci, then ${again()} again.${tail(built.output)}`)

    step(9)
    if (databaseExists) world.log('   Already there.')
    else {
      const created = await world.wrangler(['d1', 'create', database])
      if (created.code !== 0) {
        throw new Stop(`Could not make a database called ${database}. Nothing else was changed. If the message says the name is taken or not allowed, choose another with npm run setup -- --name <another-name>.${tail(created.output)}`)
      }
      world.log(`   Made a database called ${database}.`)
    }

    step(10)
    world.log('   Applying any new database changes. This can take a minute.')
    const config = await world.builtConfig()
    if (!config) throw new Stop(`The build did not leave its Worker configuration in dist/. Nothing was deployed. Run ${again()} again.`)
    const migrated = await world.wrangler(['d1', 'migrations', 'apply', database, '--remote', '--config', config])
    if (migrated.code !== 0) {
      if (/Couldn't find a D1 DB/i.test(migrated.output)) {
        throw new Stop(`Cloudflare does not list the database called ${database} yet. A new database can take a minute to appear. Nothing was deployed. Wait a minute, then run ${again()} again: it will use the same database.${tail(migrated.output)}`)
      }
      throw new Stop(
        `The database changes did not apply. Nothing was deployed, so a copy that is already running is unchanged. Run ${again()} again: changes that did apply are skipped. If it fails the same way, the message below says which change and why.${tail(migrated.output)}`,
      )
    }

    const newSecrets = Object.keys(values).length
    step(11, newSecrets === 0 ? 'no new secrets' : `${newSecrets} new secrets`)
    world.log('   Uploading. This takes up to a minute.')
    const secretsFile = newSecrets > 0 ? await world.writeSecretsFile(values) : null
    let deployed: RunResult
    try {
      deployed = await world.wrangler(['deploy', '--name', name, ...(secretsFile ? ['--secrets-file', secretsFile.file] : [])])
    } finally {
      await secretsFile?.remove()
    }
    if (deployed.code !== 0) {
      throw new Stop(`The deploy did not finish. The database is ready and a copy that was already running is unchanged. Run ${again()} again.${tail(deployed.output)}`)
    }
    const address = deployed.output.match(/https:\/\/[\w.-]+\.workers\.dev/)?.[0] ?? null
    await world.recordCopy({ name, database })

    step(12)
    const shown = address ?? 'YOUR-ADDRESS (shown in your Cloudflare dashboard under Workers)'
    world.log(`   Backroom is at ${shown}`)
    world.log('   Next:')
    world.log('   - In your Google OAuth client, add these two Authorized redirect URIs (docs/google-setup.md, step 5):')
    world.log(`       ${shown}/api/auth/google/callback`)
    world.log(`       ${shown}/api/calendar/callback`)
    world.log('   - Open the address and sign in with the owner email. The setup wizard asks for the business details.')
    world.log('   - To bring in past schedules, see docs/import.md.')
    return address ?? ''
  } catch (error) {
    if (error instanceof Stop) world.log(`\nSetup stopped: ${error.message}`)
    throw error
  }
}

/** The Worker configuration the last build wrote, found through the redirect file `wrangler deploy` itself follows. */
export async function builtConfig(): Promise<string | null> {
  try {
    const redirect = JSON.parse(await readFile(path.join(repoRoot, '.wrangler', 'deploy', 'config.json'), 'utf8')) as { configPath?: string }
    return redirect.configPath ? path.resolve(repoRoot, '.wrangler', 'deploy', redirect.configPath) : null
  } catch {
    return null
  }
}

export function realWorld(): SetupWorld {
  return {
    wrangler: (args) => wrangler(args, { echo: false }),
    build: (name, database) => vite(['build'], { env: { BACKROOM_NAME: name, BACKROOM_DATABASE: database } }),
    builtConfig,
    async ask(question) {
      const prompt = createInterface({ input: process.stdin, output: process.stdout })
      try {
        return await prompt.question(question)
      } finally {
        prompt.close()
      }
    },
    async writeSecretsFile(values) {
      const folder = await mkdtemp(path.join(tmpdir(), 'backroom-setup-'))
      const file = path.join(folder, 'secrets.json')
      // Ctrl+C would otherwise skip the `finally` that removes it, leaving the keys on disk.
      const onInterrupt = () => {
        rmSync(folder, { recursive: true, force: true })
        process.exit(130)
      }
      process.once('SIGINT', onInterrupt)
      await writeFile(file, JSON.stringify(values), { mode: 0o600 })
      return {
        file,
        remove: async () => {
          process.off('SIGINT', onInterrupt)
          await rm(folder, { recursive: true, force: true })
        },
      }
    },
    randomKey: () => randomBytes(32).toString('hex'),
    interactive: Boolean(process.stdin.isTTY),
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID || null,
    recordCopy: (copy) => recordCopy(copy),
    nodeMajor: Number(process.versions.node.split('.')[0]),
    hasPackages: existsSync(path.join(repoRoot, 'node_modules', 'wrangler', 'package.json')),
    log: (line) => console.log(line),
  }
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  const args = new Set(process.argv.slice(2))
  const answers = Object.fromEntries(SECRETS.flatMap((secret) => ('flag' in secret && flag(secret.flag) ? [[secret.flag, flag(secret.flag)]] : [])))
  const name = flag('name')
  const database = flag('database')
  try {
    await setup(realWorld(), { dryRun: args.has('--dry-run'), yes: args.has('--yes'), newSessionKey: args.has('--new-session-key'), answers, ...(name !== undefined ? { name } : {}), ...(database !== undefined ? { database } : {}) })
  } catch (error) {
    if (!(error instanceof Stop)) console.error(error)
    process.exit(1)
  }
}
