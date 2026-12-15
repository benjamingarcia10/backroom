/**
 * `npm run deploy`: builds, applies the database migrations and deploys one
 * copy of Backroom, and says which copy before it touches anything.
 *
 *   npm run deploy                          the copy wrangler.jsonc names (what the Deploy to Cloudflare button runs)
 *   npm run deploy -- --name corner-shop    the copy `npm run setup -- --name corner-shop` made
 *   BACKROOM_NAME=corner-shop npm run deploy   the same, from the environment
 *   npm run deploy -- --name shop --database shop-db   a Deploy button copy whose database has its own name
 *
 * A name is used the way setup uses it: the database is called by it too,
 * unless --database, BACKROOM_DATABASE or setup's record of the copy names
 * another. The build, the migrations and the deploy all get the same names. Without a name, when setup has deployed named copies from this clone,
 * it asks which one at a terminal and stops anywhere else, so an update meant
 * for a rehearsal copy never lands on the live one by default.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { readCopies, type Copy } from './lib/copies.ts'
import { flag, repoRoot, vite, wrangler, type RunResult } from './lib/run.ts'
import { builtConfig, deploymentName, Stop } from './setup.ts'

export interface DeployWorld {
  wrangler(args: string[]): Promise<RunResult>
  /** Builds for a named copy and its database, or for the copy wrangler.jsonc names when null. */
  build(copy: Copy | null): Promise<RunResult>
  builtConfig(): Promise<string | null>
  /** The Worker and database names in wrangler.jsonc. */
  configured(): Promise<{ worker: string; database: string }>
  copies(): Promise<Copy[]>
  ask(question: string): Promise<string>
  interactive: boolean
  log(line: string): void
}

export interface DeployOptions {
  /** From --name. */
  name?: string
  /** From the BACKROOM_NAME environment variable. */
  envName?: string
  /** From --database. */
  database?: string
  /** From the BACKROOM_DATABASE environment variable. */
  envDatabase?: string
}

function tail(output: string): string {
  const lines = output.trim().split(/\r?\n/).slice(-12)
  return lines.length === 0 ? '' : `\n\nWhat Wrangler said:\n${lines.map((line) => `  ${line}`).join('\n')}`
}

/** The copy to update, or null for the one wrangler.jsonc names. */
async function chooseCopy(world: DeployWorld, options: DeployOptions, configured: { worker: string }): Promise<Copy | null> {
  const copies = await world.copies()
  const given = options.name ?? (options.envName || undefined)
  let copy: Copy | null = null
  if (given !== undefined) {
    if (!deploymentName(given)) throw new Stop(`"${given}" cannot be a Worker name. Use lowercase letters, numbers and dashes.`)
    world.log(options.name !== undefined ? `Copy: ${given}, from --name.` : `Copy: ${given}, from BACKROOM_NAME in your environment.`)
    copy = { name: given, database: copies.find((each) => each.name === given)?.database ?? given }
  } else {
    const named = copies.filter((each) => each.name !== configured.worker)
    if (named.length > 0) {
      const choices = [configured.worker, ...named.map((each) => each.name)]
      if (!world.interactive) {
        throw new Stop(`npm run setup made more than one copy from this clone (${choices.join(', ')}). Say which to update: npm run deploy -- --name <name>. Nothing was changed.`)
      }
      const typed = (await world.ask(`npm run setup made these copies from this clone: ${choices.join(', ')}. Type the name of the one to update: `)).trim()
      if (!choices.includes(typed)) throw new Stop(`That is not one of ${choices.join(', ')}. Nothing was changed.`)
      copy = named.find((each) => each.name === typed) ?? null
    }
  }
  const database = options.database ?? (options.envDatabase || undefined)
  if (database !== undefined) {
    if (!deploymentName(database)) throw new Stop(`"${database}" cannot be a database name. Use lowercase letters, numbers and dashes.`)
    if (!copy) throw new Stop('A database name needs the copy name too: npm run deploy -- --name <name> --database <database>. Nothing was changed.')
    copy = { ...copy, database }
  }
  return copy
}

export async function deploy(world: DeployWorld, options: DeployOptions): Promise<void> {
  try {
    const configured = await world.configured()
    const copy = await chooseCopy(world, options, configured)
    const worker = copy?.name ?? configured.worker
    const database = copy?.database ?? configured.database
    world.log(`Deploying the Worker ${worker} with the database ${database}.`)

    world.log('Building. This takes about a minute.')
    const built = await world.build(copy)
    if (built.code !== 0) throw new Stop(`The build failed, so nothing was sent to Cloudflare.${tail(built.output)}`)

    world.log(`Applying any new database changes to ${database}.`)
    let migrateArgs = ['d1', 'migrations', 'apply', 'DB', '--remote']
    if (copy) {
      const config = await world.builtConfig()
      if (!config) throw new Stop('The build did not leave its Worker configuration in dist/. Nothing was deployed.')
      migrateArgs = ['d1', 'migrations', 'apply', copy.database, '--remote', '--config', config]
    }
    const migrated = await world.wrangler(migrateArgs)
    if (migrated.code !== 0) throw new Stop(`The database changes did not apply, so nothing was deployed.${tail(migrated.output)}`)

    world.log(`Uploading ${worker}.`)
    const deployed = await world.wrangler(['deploy', ...(copy ? ['--name', copy.name] : [])])
    if (deployed.code !== 0) throw new Stop(`The deploy did not finish; ${worker} still runs the version it had.${tail(deployed.output)}`)
    world.log(deployed.output.trim().split(/\r?\n/).slice(-6).join('\n'))
  } catch (error) {
    if (error instanceof Stop) world.log(`\nDeploy stopped: ${error.message}`)
    throw error
  }
}

/** The two names wrangler.jsonc gives. Its comments are whole lines, so dropping those leaves JSON. */
async function configuredNames(): Promise<{ worker: string; database: string }> {
  const text = await readFile(path.join(repoRoot, 'wrangler.jsonc'), 'utf8')
  const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, '')) as { name: string; d1_databases: Array<{ binding: string; database_name: string }> }
  return { worker: config.name, database: config.d1_databases.find((each) => each.binding === 'DB')?.database_name ?? config.name }
}

function realWorld(): DeployWorld {
  return {
    wrangler: (args) => wrangler(args, { echo: false }),
    build: (copy) => vite(['build'], { env: { BACKROOM_NAME: copy?.name ?? '', BACKROOM_DATABASE: copy?.database ?? '' } }),
    builtConfig,
    configured: configuredNames,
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
      ...(process.env.BACKROOM_DATABASE ? { envDatabase: process.env.BACKROOM_DATABASE } : {}),
    })
  } catch (error) {
    if (!(error instanceof Stop)) console.error(error)
    process.exit(1)
  }
}
