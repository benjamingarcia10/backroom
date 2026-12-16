/**
 * Sets up a Backroom on your own Cloudflare account from a clone of the
 * repository: checks what it needs, finds the copy and its database in
 * Cloudflare, asks once for what only you know, builds, makes the database
 * if it is missing, applies the migrations and deploys, then prints the
 * address and what to do next.
 *
 *   npm run setup                              asks for a name, `backroom` if you just press Enter
 *   npm run setup -- --name corner-shop        a copy called corner-shop
 *   npm run setup -- --dry-run                 lists every step and touches nothing
 *
 * Running setup again with the same name updates that copy after asking;
 * another name makes a separate copy and never touches the first. The name
 * only ever travels on the command line and into the build in `dist/`: no
 * tracked file changes.
 *
 * Nobody types which database a copy uses. A new copy gets a database of its
 * own name, which setup makes, or uses if it is there and provably empty and
 * unused. A copy that exists uses the database its Worker is bound to, which
 * setup reads from Cloudflare (scripts/lib/copy.ts). Either way the database
 * must be this copy's own, or setup stops before changing anything.
 *
 * It reads everything it needs before it changes anything, and it makes a
 * random key only when Cloudflare has said that key is not set. A key that
 * is set is never replaced, so a second run keeps everyone signed in and the
 * Calendar connection working.
 *
 * Answers can come from flags instead of prompts: --owner-email,
 * --google-client-id, and --yes to update an existing copy and use the
 * account without asking. The Google client secret comes from
 * GOOGLE_CLIENT_SECRET in the environment, never a flag.
 *
 *   npm run setup -- --name <name> --new-session-key
 *
 * replaces the copy's SESSION_KEY on purpose and binds its database to the
 * new key. It goes on only when Cloudflare confirms which database the copy
 * is bound to, and after the person types both names.
 *
 * --database <database> is a last resort for a copy whose binding Cloudflare
 * will not show. It is checked against the binding whenever that can be
 * read, and it never works for a new copy or for --new-session-key.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { deploymentFingerprint, rebindStatement } from '../src/shared/fingerprint.ts'
import { recordCopy } from './lib/copies.ts'
import { BACKROOM_SECRETS, buildEnv, deploymentName, markDatabase, NAME_RULE, parseJson, readRepoConfig, resolveCopy, SOURCE_SAID, Stop, tail, targetCopy, type RepoConfig, type ResolvedCopy } from './lib/copy.ts'
import { flag, repoRoot, vite, wrangler, type RunResult } from './lib/run.ts'

export { deploymentName, Stop }

export const DEFAULT_NAME = 'backroom'
const MIN_NODE = 24

type SecretName = (typeof BACKROOM_SECRETS)[number]
/** flag null: only the environment variable of the same name answers it, because a flag leaves the secret in shell history and the process list. */
type Secret = { name: SecretName; flag: string | null; question: string } | { name: SecretName; random: true }

/** The secrets a deployment needs, in the order they are asked for. The random ones are made, never asked. */
export const SECRETS: readonly Secret[] = [
  { name: 'OWNER_EMAIL', flag: 'owner-email', question: 'The Google account email of the business owner. Only this account can run the first-time setup in the app' },
  { name: 'GOOGLE_CLIENT_ID', flag: 'google-client-id', question: 'The OAuth client ID from your Google Cloud project (docs/google-setup.md shows where to find it)' },
  { name: 'GOOGLE_CLIENT_SECRET', flag: null, question: 'The OAuth client secret that belongs to that client ID' },
  { name: 'SESSION_KEY', random: true },
  { name: 'TOKEN_KEY', random: true },
]

/** Everything the script does to the outside world, so a test can stand in for Cloudflare. */
export interface SetupWorld {
  wrangler(args: string[]): Promise<RunResult>
  /** Builds the app for one copy; the variables name the Worker and the database that was found for it. */
  build(env: Record<string, string>): Promise<RunResult>
  /** The Worker configuration the last build wrote, which carries the names. `wrangler deploy` finds it on its own; the D1 commands need it named. */
  builtConfig(): Promise<string | null>
  /** The Worker and database wrangler.jsonc in this folder names. */
  configured(): Promise<RepoConfig>
  ask(question: string): Promise<string>
  writeSecretsFile(values: Record<string, string>): Promise<{ file: string; remove: () => Promise<void> }>
  randomKey(): string
  /** Keeps Ctrl+C from ending the run until released, and says whether it was pressed, so a step that must be undone can be. */
  holdInterrupt(): { interrupted(): boolean; release(): void }
  /** False when nobody is at a terminal to answer, as in a build: every question that guards data then stops the run. */
  interactive: boolean
  /** CLOUDFLARE_ACCOUNT_ID, which picks the account when the sign-in reaches more than one. */
  accountId: string | null
  /** Notes in git-ignored local state that a copy with this name was set up from this clone, so `npm run deploy` can ask which. */
  recordCopy(name: string): Promise<void>
  /** The environment, for WRANGLER_CI_OVERRIDE_NAME, which `wrangler deploy` obeys over --name. */
  env: Record<string, string | undefined>
  nodeMajor: number
  hasPackages: boolean
  log(line: string): void
}

export interface SetupOptions {
  dryRun: boolean
  /** From --name. Asked for when missing, except on a dry run. */
  name?: string
  /** From --database: the last resort for a copy whose live binding cannot be read. */
  database?: string
  /** From --yes: update an existing copy without asking. It never answers for --new-session-key. */
  yes: boolean
  /** From --new-session-key: make a new SESSION_KEY for an existing copy and bind its database to it. */
  newSessionKey?: boolean
  answers: Partial<Record<string, string>>
}

const STEPS = [
  'Check Node.js',
  'Check the packages are installed',
  'Choose the name of this copy',
  'Check which Cloudflare account you are signed in to',
  'Find the copy and its database in Cloudflare',
  'Ask for what only you know',
  'Make the random keys the Worker does not have',
  'Build the app',
  'Make the database if it is missing',
  'Apply the database migrations and mark the database as this copy’s',
  'Deploy, sending only the secrets that are new',
  'Print the address and the next steps',
] as const

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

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

const MANUAL_REBIND = 'docs/deploy.md, "Binding a database to a key by hand", has the steps for doing it yourself.'

/**
 * The one way to move a copy's database to a new key, on purpose. It goes on
 * only when Cloudflare itself says this Worker is bound to this database and
 * the database is marked as this copy's, and after the person types both
 * names. Then the database is bound to the new key and the key installed.
 *
 * If anything stops it after the database was written, the fingerprint the
 * database had before is written back, whether the cause was an error, an
 * exception or Ctrl+C. A new key is made on every run and kept nowhere: a
 * run needs nothing from an earlier one, only the binding and the mark, so
 * running it again always ends with the database and the Worker on one key.
 */
async function rotateSessionKey(world: SetupWorld, copy: ResolvedCopy, account: string, again: string): Promise<string> {
  const { name, database, state } = copy
  if (copy.secrets === null) throw new Stop(`There is no copy called ${name} on this account, so there is no key to replace. Nothing was changed.`)
  const held = copy.secrets
  const missing = BACKROOM_SECRETS.filter((secret) => !held.has(secret))
  if (missing.length > 0) throw new Stop(`The Worker called ${name} is missing ${missing.join(', ')}, so it is not a working Backroom copy. Nothing was changed.`)
  if (copy.source !== 'binding') throw new Stop(`A new SESSION_KEY is made only when Cloudflare itself confirms which database ${name} is bound to. Nothing was changed. ${MANUAL_REBIND}`)
  const previous = state.fingerprint
  if (previous === null) {
    throw new Stop(`The database called ${database.name} is not bound to any key yet: ${name} claims it the next time it is opened. There is nothing to re-bind. Nothing was changed.`)
  }
  if (state.owner !== name) throw new Stop(`The database called ${database.name} is not marked as ${name}'s. Nothing was changed. ${MANUAL_REBIND}`)

  world.log(`   Copy (Worker): ${name}`)
  world.log(`   Database: ${database.name}, ${SOURCE_SAID[copy.source]}`)
  world.log(`   Cloudflare account: ${account}`)
  world.log(`   The database ${database.name} will accept only the copy ${name} from now on; any other copy using it will be refused.`)
  world.log(`   ${name} gets a new SESSION_KEY: everyone is signed out, and every PIN and shared device stops working until set up again.`)
  if (!world.interactive) throw new Stop('A new SESSION_KEY is made only for a person at a terminal. Nothing was changed.')
  if ((await world.ask('Type the name of the copy to go on: ')).trim() !== name) throw new Stop('That was not the name of the copy. Nothing was changed.')
  if ((await world.ask('Type the name of its database: ')).trim() !== database.name) throw new Stop('That was not the name of the database. Nothing was changed.')

  const key = world.randomKey()
  const execute = (sql: string) => world.wrangler(['d1', 'execute', database.id ?? database.name, '--remote', '--command', sql])
  const hold = world.holdInterrupt()
  let reached: 'nothing' | 'database' | 'key' | 'done' = 'nothing'
  let said = ''
  let restored: boolean | null = null
  try {
    if (hold.interrupted()) throw new Stop('interrupted')
    reached = 'database'
    const bound = await execute(rebindStatement(await deploymentFingerprint(key)))
    said = bound.output
    if (bound.code !== 0 || hold.interrupted()) throw new Stop('the database step')
    reached = 'key'
    const file = await world.writeSecretsFile({ SESSION_KEY: key })
    let installed: RunResult
    try {
      installed = await world.wrangler(['secret', 'bulk', file.file, '--name', name])
    } finally {
      await file.remove()
    }
    said = installed.output
    if (installed.code !== 0) throw new Stop('the key step')
    reached = 'done'
  } catch (error) {
    if (!(error instanceof Stop)) said = String(error)
  } finally {
    if (reached === 'database' || reached === 'key') {
      try {
        restored = (await execute(rebindStatement(previous))).code === 0
      } catch {
        restored = false
      }
    }
    hold.release()
  }

  if (reached === 'nothing') throw new Stop('Stopped before anything was written. Nothing was changed.')
  if (reached !== 'done') {
    const did =
      reached === 'database'
        ? `The run stopped at the step that binds ${database.name} to the new key, so ${database.name} may or may not have taken it. ${name}'s SESSION_KEY was not touched.`
        : `Setup bound ${database.name} to a new key, then stopped at the step that gives ${name} the key, so ${name} may or may not have it.`
    const undo = restored
      ? `Setup then wrote back the fingerprint ${database.name} had before, and Cloudflare accepted that.`
      : `Setup then tried to write back the fingerprint ${database.name} had before, and Cloudflare did not confirm that either.`
    throw new Stop(
      `${did} ${undo} To see where that leaves ${name}, open it in a browser: if it says it cannot open its data, run ${again} again. Running it again is always safe: it needs no earlier key, makes a new one and does both steps.${tail(said)}`,
    )
  }
  world.log(`   ${name} has a new SESSION_KEY and ${database.name} is bound to it. Open ${name} in a browser to check it shows the sign-in page, then sign in again and set PINs and shared devices up again.`)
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
      world.log(`Dry run for a copy called ${name}: this lists what setup would do. It runs nothing and contacts nobody.`)
      const asked = SECRETS.flatMap((secret) => ('random' in secret ? [] : [secret.name]))
      const made = SECRETS.flatMap((secret) => ('random' in secret ? [secret.name] : []))
      const lines = [
        `Needs Node.js ${MIN_NODE} or newer. This computer has ${world.nodeMajor}: ${world.nodeMajor >= MIN_NODE ? 'fine' : 'too old'}.`,
        `Needs npm ci to have run: ${world.hasPackages ? 'it has' : 'it has not'}.`,
        `Would use ${name}${options.name ? ', from --name' : `, or ask, with ${DEFAULT_NAME} if you press Enter`}.`,
        'Would run: wrangler whoami --json, print the account it will use, and ask to go on (--yes answers).',
        `Would read, and change nothing: wrangler secret list --name ${name}; wrangler d1 list --json; for a Worker that exists, wrangler deployments status --name ${name} --json and wrangler versions view <its-version> --name ${name} --json, to see which database it is bound to; and two SELECTs on that database to see whose it is. A new copy uses a database called ${name}, and only if it is missing or empty and unused. Anything else stops the run. If the Worker exists, would ask before updating it.`,
        `Would ask for ${asked.join(', ')}, each only if the Worker does not have it.`,
        `Would make ${made.join(' and ')} from 32 random bytes each, only if the Worker does not have it. A key that is set is never replaced.`,
        `Would run: vite build, for the Worker ${name} and the database found for it`,
        `Would run: wrangler d1 create <database>, only for a new copy with no database of its name.`,
        `Would run: wrangler d1 migrations apply <database> --remote --config <the configuration the build wrote>, then mark the database as ${name}'s if it is not marked yet.`,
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
    let asked = options.name ?? null
    while (asked === null) {
      const answer = (await world.ask(`Name for this copy of Backroom. It becomes the start of its web address (press Enter for ${DEFAULT_NAME}): `)).trim()
      asked = deploymentName(answer === '' ? DEFAULT_NAME : answer)
      if (asked === null) world.log(`   ${NAME_RULE}`)
    }
    const { name, config, overridden } = targetCopy(asked, await world.configured(), world.env)
    world.log(overridden ? `   ${name}, from WRANGLER_CI_OVERRIDE_NAME in your environment, which Wrangler deploys to in place of ${asked}. Unset it to set up ${asked}.` : `   ${name}`)
    const again = `npm run setup -- --name ${name}${options.newSessionKey ? ' --new-session-key' : ''}`

    step(3)
    const account = await confirmAccount(world, options, again)

    step(4)
    const copy = await resolveCopy(world.wrangler, {
      name,
      config,
      command: again,
      ...(options.database !== undefined ? { database: options.database } : {}),
      ...(options.newSessionKey ? { liveOnly: `A new SESSION_KEY is made only when Cloudflare itself confirms which database ${name} is bound to. Nothing was changed. ${MANUAL_REBIND}` } : {}),
    })
    const { database } = copy
    const existing = copy.secrets ?? new Set<string>()
    if (options.newSessionKey) return await rotateSessionKey(world, copy, account, again)
    if (copy.secrets === null) {
      world.log(`   There is no Worker called ${name} yet, so setup will make one.`)
      world.log(database.id === null ? `   There is no database called ${database.name} yet, so setup will make one.` : `   An empty database called ${database.name} is on this account and no copy has used it, so setup will use it.`)
    } else {
      world.log(`   A Worker called ${name} is already on this account. Already set: ${[...existing].join(', ')}. Those are kept as they are.`)
      world.log(copy.born ? `   It has not run Backroom yet. Its database will be ${database.name}.` : `   Its database is ${database.name}, ${SOURCE_SAID[copy.source]}; its data stays.`)
      if (!options.yes) {
        await askToGoOn(world, `Update the copy called ${name} to this version? Its data, sign-ins and keys stay as they are. (y/N): `, `Nothing was changed. To make a separate copy instead, run npm run setup -- --name <another-name>.`)
      }
    }

    step(5)
    const values: Record<string, string> = {}
    for (const secret of SECRETS) {
      if ('random' in secret || existing.has(secret.name)) continue
      let answer = (secret.flag === null ? world.env[secret.name] : options.answers[secret.flag])?.trim() ?? ''
      while (answer === '' || (secret.name === 'OWNER_EMAIL' && !EMAIL.test(answer))) {
        if (answer !== '') world.log('   That does not look like an email address. Try again.')
        answer = (await world.ask(`${secret.question}: `)).trim()
      }
      values[secret.name] = answer
    }
    if (Object.keys(values).length === 0) world.log('   Nothing to ask.')

    step(6)
    for (const secret of SECRETS) {
      if (!('random' in secret) || existing.has(secret.name)) continue
      values[secret.name] = world.randomKey()
      world.log(`   Made ${secret.name}.`)
    }

    step(7)
    world.log('   Building. This takes about a minute.')
    const built = await world.build(buildEnv(copy))
    if (built.code !== 0) throw new Stop(`The build failed, so nothing was sent to Cloudflare. Run npm ci, then ${again} again.${tail(built.output)}`)

    step(8)
    if (database.id !== null) world.log('   Already there.')
    else {
      const created = await world.wrangler(['d1', 'create', database.name])
      if (created.code !== 0) {
        throw new Stop(`Could not make a database called ${database.name}. Nothing else was changed. If the message says the name is taken or not allowed, choose another with npm run setup -- --name <another-name>.${tail(created.output)}`)
      }
      world.log(`   Made a database called ${database.name}.`)
    }

    step(9)
    world.log('   Applying any new database changes. This can take a minute.')
    const builtPath = await world.builtConfig()
    if (!builtPath) throw new Stop(`The build did not leave its Worker configuration in dist/. Nothing was deployed. Run ${again} again.`)
    const migrated = await world.wrangler(['d1', 'migrations', 'apply', database.name, '--remote', '--config', builtPath])
    if (migrated.code !== 0) {
      if (/Couldn't find a D1 DB/i.test(migrated.output)) {
        throw new Stop(`Cloudflare does not list the database called ${database.name} yet. A new database can take a minute to appear. Nothing was deployed. Wait a minute, then run ${again} again: it will use the same database.${tail(migrated.output)}`)
      }
      throw new Stop(
        `The database changes did not apply. Nothing was deployed, so a copy that is already running is unchanged. Run ${again} again: changes that did apply are skipped. If it fails the same way, the message below says which change and why.${tail(migrated.output)}`,
      )
    }
    await markDatabase(world.wrangler, copy)

    const newSecrets = Object.keys(values).length
    step(10, newSecrets === 0 ? 'no new secrets' : `${newSecrets} new secrets`)
    world.log('   Uploading. This takes up to a minute.')
    const secretsFile = newSecrets > 0 ? await world.writeSecretsFile(values) : null
    let deployed: RunResult
    try {
      deployed = await world.wrangler(['deploy', '--name', name, ...(secretsFile ? ['--secrets-file', secretsFile.file] : [])])
    } finally {
      await secretsFile?.remove()
    }
    if (deployed.code !== 0) {
      throw new Stop(`The deploy did not finish. The database is ready and a copy that was already running is unchanged. Run ${again} again.${tail(deployed.output)}`)
    }
    const address = deployed.output.match(/https:\/\/[\w.-]+\.workers\.dev/)?.[0] ?? null
    await world.recordCopy(name)

    step(11)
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

/** How many callers are holding Ctrl+C. While any is, the secrets file is still deleted on Ctrl+C but the run goes on to undo its step. */
let holds = 0

export function realWorld(): SetupWorld {
  return {
    wrangler: (args) => wrangler(args, { echo: false }),
    build: (env) => vite(['build'], { env }),
    builtConfig,
    configured: () => readRepoConfig(),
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
        if (holds === 0) process.exit(130)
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
    holdInterrupt() {
      let pressed = false
      const onInterrupt = () => {
        pressed = true
      }
      holds += 1
      process.on('SIGINT', onInterrupt)
      return {
        interrupted: () => pressed,
        release: () => {
          holds -= 1
          process.off('SIGINT', onInterrupt)
        },
      }
    },
    interactive: Boolean(process.stdin.isTTY),
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID || null,
    env: process.env,
    recordCopy: (name) => recordCopy(name),
    nodeMajor: Number(process.versions.node.split('.')[0]),
    hasPackages: existsSync(path.join(repoRoot, 'node_modules', 'wrangler', 'package.json')),
    log: (line) => console.log(line),
  }
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  const args = new Set(process.argv.slice(2))
  if (process.argv.slice(2).some((arg) => arg === '--google-client-secret' || arg.startsWith('--google-client-secret='))) {
    console.error('Setup no longer takes --google-client-secret, because a secret on the command line is kept in your shell history and shown to other programs. Nothing was changed. Leave it out to be asked for it, or set GOOGLE_CLIENT_SECRET in the environment (docs/deploy.md shows how).')
    process.exit(1)
  }
  const answers = Object.fromEntries(SECRETS.flatMap((secret) => ('flag' in secret && secret.flag !== null && flag(secret.flag) ? [[secret.flag, flag(secret.flag)]] : [])))
  const name = flag('name')
  const database = flag('database')
  try {
    await setup(realWorld(), { dryRun: args.has('--dry-run'), yes: args.has('--yes'), newSessionKey: args.has('--new-session-key'), answers, ...(name !== undefined ? { name } : {}), ...(database !== undefined ? { database } : {}) })
  } catch (error) {
    if (!(error instanceof Stop)) console.error(error)
    process.exit(1)
  }
}
