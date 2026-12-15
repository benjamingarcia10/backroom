/**
 * `npm run deploy`: builds, applies the database migrations and deploys one
 * copy of Backroom, and says which copy and which database before it changes
 * anything.
 *
 *   npm run deploy                          the copy wrangler.jsonc names (what the Deploy to Cloudflare button runs)
 *   npm run deploy -- --name corner-shop    the copy `npm run setup -- --name corner-shop` made
 *   BACKROOM_NAME=corner-shop npm run deploy   the same, from the environment
 *
 * The database is never typed. It is found the way setup finds it
 * (scripts/lib/copy.ts): from the Worker's live binding in Cloudflare, or
 * from the database id the Deploy button wrote into this folder's
 * wrangler.jsonc, and it must be marked as this copy's own or be empty and
 * unused. --database is the last resort when Cloudflare will not show the
 * binding, and is checked against it whenever it can be read.
 *
 * Without a name, when setup has deployed named copies from this clone, it
 * asks which one at a terminal and stops anywhere else, so an update meant
 * for a rehearsal copy never lands on the live one by default.
 */
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { readCopies } from './lib/copies.ts'
import { buildEnv, deploymentName, markDatabase, NAME_RULE, readRepoConfig, resolveCopy, SOURCE_SAID, Stop, tail, targetCopy, workersBuild, type RepoConfig } from './lib/copy.ts'
import { flag, vite, wrangler, type RunResult } from './lib/run.ts'
import { builtConfig } from './setup.ts'

export interface DeployWorld {
  wrangler(args: string[]): Promise<RunResult>
  /** Builds the app for one copy; the variables name the Worker and the database that was found for it. */
  build(env: Record<string, string>): Promise<RunResult>
  builtConfig(): Promise<string | null>
  /** The Worker and database wrangler.jsonc in this folder names. */
  configured(): Promise<RepoConfig>
  /** The copies setup deployed from this clone. */
  copies(): Promise<string[]>
  ask(question: string): Promise<string>
  interactive: boolean
  /** The environment, for the variables Cloudflare's build system sets for Wrangler. */
  env: Record<string, string | undefined>
  log(line: string): void
}

export interface DeployOptions {
  /** From --name. */
  name?: string
  /** From the BACKROOM_NAME environment variable. */
  envName?: string
  /** From --database: the last resort for a copy whose live binding cannot be read. */
  database?: string
}

async function chooseCopy(world: DeployWorld, options: DeployOptions, configured: RepoConfig): Promise<string> {
  const given = options.name ?? (options.envName || undefined)
  if (given !== undefined) {
    if (!deploymentName(given)) throw new Stop(`"${given}" cannot be a Worker name. ${NAME_RULE}`)
    world.log(options.name !== undefined ? `Copy: ${given}, from --name.` : `Copy: ${given}, from BACKROOM_NAME in your environment.`)
    return given
  }
  const named = (await world.copies()).filter((each) => each !== configured.worker)
  if (named.length === 0) return configured.worker
  const choices = [configured.worker, ...named]
  if (!world.interactive) {
    throw new Stop(`npm run setup made more than one copy from this clone (${choices.join(', ')}). Say which to update: npm run deploy -- --name <name>. Nothing was changed.`)
  }
  const typed = (await world.ask(`npm run setup made these copies from this clone: ${choices.join(', ')}. Type the name of the one to update: `)).trim()
  if (!choices.includes(typed)) throw new Stop(`That is not one of ${choices.join(', ')}. Nothing was changed.`)
  return typed
}

export async function deploy(world: DeployWorld, options: DeployOptions): Promise<void> {
  try {
    if (options.database !== undefined && !deploymentName(options.database)) throw new Stop(`"${options.database}" cannot be a database name. ${NAME_RULE}`)
    const configured = await world.configured()
    const chosen = await chooseCopy(world, options, configured)
    const { name, config, overridden } = targetCopy(chosen, configured, world.env)
    if (overridden) world.log(`Copy: ${name}, from WRANGLER_CI_OVERRIDE_NAME, which Wrangler deploys to in place of ${chosen}.`)
    const copy = await resolveCopy(world.wrangler, {
      name,
      config,
      command: `npm run deploy -- --name ${name}`,
      workersBuild: workersBuild(world.env),
      ...(options.database !== undefined ? { database: options.database } : {}),
    })
    const { database } = copy
    const checked = copy.unchecked.length === 0
    if (database.id === null && copy.secrets === null) {
      throw new Stop(`There is no copy called ${name} on this account yet, and no database for one. Nothing was changed. Make the copy with: npm run setup -- --name ${name}`)
    }
    world.log(`Deploying the Worker ${name} with the database ${database.name} (${SOURCE_SAID[copy.source]}).`)
    if (!checked) {
      world.log(`Not checked, because Cloudflare refused this build's token: ${copy.unchecked.join('; ')}. Going on with the database this repository's configuration names, and not marking it. The app itself still refuses a database that is bound to another copy's key.`)
    }

    world.log('Building. This takes about a minute.')
    const built = await world.build(buildEnv(copy))
    if (built.code !== 0) throw new Stop(`The build failed, so nothing was sent to Cloudflare.${tail(built.output)}`)

    if (database.id === null && checked) {
      const created = await world.wrangler(['d1', 'create', database.name])
      if (created.code !== 0) throw new Stop(`Could not make a database called ${database.name}. Nothing else was changed.${tail(created.output)}`)
      world.log(`Made a database called ${database.name}.`)
    }

    world.log(`Applying any new database changes to ${database.name}.`)
    const builtPath = await world.builtConfig()
    if (!builtPath) throw new Stop('The build did not leave its Worker configuration in dist/. Nothing was deployed.')
    const migrated = await world.wrangler(['d1', 'migrations', 'apply', database.name, '--remote', '--config', builtPath])
    if (migrated.code !== 0) throw new Stop(`The database changes did not apply, so nothing was deployed.${tail(migrated.output)}`)
    await markDatabase(world.wrangler, copy)

    world.log(`Uploading ${name}.`)
    const deployed = await world.wrangler(['deploy', '--name', name])
    if (deployed.code !== 0) throw new Stop(`The deploy did not finish; ${name} still runs the version it had.${tail(deployed.output)}`)
    world.log(deployed.output.trim().split(/\r?\n/).slice(-6).join('\n'))
  } catch (error) {
    if (error instanceof Stop) world.log(`\nDeploy stopped: ${error.message}`)
    throw error
  }
}

function realWorld(): DeployWorld {
  return {
    wrangler: (args) => wrangler(args, { echo: false }),
    build: (env) => vite(['build'], { env }),
    builtConfig,
    configured: () => readRepoConfig(),
    copies: () => readCopies(),
    async ask(question) {
      const prompt = createInterface({ input: process.stdin, output: process.stdout })
      try {
        return await prompt.question(question)
      } finally {
        prompt.close()
      }
    },
    interactive: Boolean(process.stdin.isTTY),
    env: process.env,
    log: (line) => console.log(line),
  }
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  const name = flag('name')
  const database = flag('database')
  try {
    await deploy(realWorld(), {
      ...(name !== undefined ? { name } : {}),
      ...(database !== undefined ? { database } : {}),
      ...(process.env.BACKROOM_NAME ? { envName: process.env.BACKROOM_NAME } : {}),
    })
  } catch (error) {
    if (!(error instanceof Stop)) console.error(error)
    process.exit(1)
  }
}
