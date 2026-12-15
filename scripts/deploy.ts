/**
 * `npm run deploy`: builds, applies the database migrations and deploys one
 * copy of Backroom, and says which copy before it touches anything.
 *
 *   npm run deploy                          the copy wrangler.jsonc names (what the Deploy to Cloudflare button runs)
 *   npm run deploy -- --name corner-shop    the copy `npm run setup -- --name corner-shop` made
 *   BACKROOM_NAME=corner-shop npm run deploy   the same, from the environment
 *
 * A name is used the way setup uses it: the Worker and its database are both
 * called by it, and the build, the migrations and the deploy all get the same
 * name. Without a name, when setup has deployed named copies from this clone,
 * it asks which one at a terminal and stops anywhere else, so an update meant
 * for a rehearsal copy never lands on the live one by default.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { readCopies } from './lib/copies.ts'
import { flag, repoRoot, vite, wrangler, type RunResult } from './lib/run.ts'
import { builtConfig, deploymentName, Stop } from './setup.ts'

export interface DeployWorld {
  wrangler(args: string[]): Promise<RunResult>
  /** Builds for a named copy, or for the copy wrangler.jsonc names when null. */
  build(name: string | null): Promise<RunResult>
  builtConfig(): Promise<string | null>
  /** The Worker and database names in wrangler.jsonc. */
  configured(): Promise<{ worker: string; database: string }>
  copies(): Promise<string[]>
  ask(question: string): Promise<string>
  interactive: boolean
  log(line: string): void
}

export interface DeployOptions {
  /** From --name. */
  name?: string
  /** From the BACKROOM_NAME environment variable. */
  envName?: string
}

function tail(output: string): string {
  const lines = output.trim().split(/\r?\n/).slice(-12)
  return lines.length === 0 ? '' : `\n\nWhat Wrangler said:\n${lines.map((line) => `  ${line}`).join('\n')}`
}

async function chooseName(world: DeployWorld, options: DeployOptions, configured: { worker: string }): Promise<string | null> {
  const given = options.name ?? (options.envName || undefined)
  if (given !== undefined) {
    if (!deploymentName(given)) throw new Stop(`"${given}" cannot be a Worker name. Use lowercase letters, numbers and dashes.`)
    world.log(options.name !== undefined ? `Copy: ${given}, from --name.` : `Copy: ${given}, from BACKROOM_NAME in your environment.`)
    return given
  }
  const copies = (await world.copies()).filter((copy) => copy !== configured.worker)
  if (copies.length === 0) return null
  const choices = [configured.worker, ...copies]
  if (!world.interactive) {
    throw new Stop(`npm run setup made more than one copy from this clone (${choices.join(', ')}). Say which to update: npm run deploy -- --name <name>. Nothing was changed.`)
  }
  const typed = (await world.ask(`npm run setup made these copies from this clone: ${choices.join(', ')}. Type the name of the one to update: `)).trim()
  if (!choices.includes(typed)) throw new Stop(`That is not one of ${choices.join(', ')}. Nothing was changed.`)
  return typed === configured.worker ? null : typed
}

export async function deploy(world: DeployWorld, options: DeployOptions): Promise<void> {
  try {
    const configured = await world.configured()
    const name = await chooseName(world, options, configured)
    const worker = name ?? configured.worker
    const database = name ?? configured.database
    world.log(`Deploying the Worker ${worker} with the database ${database}.`)

    world.log('Building. This takes about a minute.')
    const built = await world.build(name)
    if (built.code !== 0) throw new Stop(`The build failed, so nothing was sent to Cloudflare.${tail(built.output)}`)

    world.log(`Applying any new database changes to ${database}.`)
    let migrateArgs = ['d1', 'migrations', 'apply', 'DB', '--remote']
    if (name) {
      const config = await world.builtConfig()
      if (!config) throw new Stop('The build did not leave its Worker configuration in dist/. Nothing was deployed.')
      migrateArgs = ['d1', 'migrations', 'apply', name, '--remote', '--config', config]
    }
    const migrated = await world.wrangler(migrateArgs)
    if (migrated.code !== 0) throw new Stop(`The database changes did not apply, so nothing was deployed.${tail(migrated.output)}`)

    world.log(`Uploading ${worker}.`)
    const deployed = await world.wrangler(['deploy', ...(name ? ['--name', name] : [])])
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
    build: (name) => vite(['build'], { env: { BACKROOM_NAME: name ?? '' } }),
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
  try {
    await deploy(realWorld(), { ...(name !== undefined ? { name } : {}), ...(process.env.BACKROOM_NAME ? { envName: process.env.BACKROOM_NAME } : {}) })
  } catch (error) {
    if (!(error instanceof Stop)) console.error(error)
    process.exit(1)
  }
}
