/**
 * Sets up a new Backroom on your own Cloudflare account from a clone of the
 * repository: checks what it needs, finds or creates the database, applies
 * the migrations, asks once for what only you know, makes the random keys,
 * builds and deploys, then prints the address and what to do next.
 *
 *   npm run setup
 *   npm run setup -- --dry-run      lists every step and touches nothing
 *
 * Safe to run again. It reuses the database, applies only new migrations,
 * and never replaces a secret that is already set, so a second run keeps
 * everyone signed in and the Calendar connection working.
 *
 * Answers can come from flags instead of prompts: --owner-email,
 * --google-client-id and --google-client-secret.
 */
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { flag, repoRoot, vite, wrangler, type RunResult } from './lib/run.ts'

export const DATABASE = 'backroom'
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
  build(): Promise<RunResult>
  ask(question: string): Promise<string>
  writeSecretsFile(values: Record<string, string>): Promise<{ file: string; remove: () => Promise<void> }>
  randomKey(): string
  nodeMajor: number
  hasPackages: boolean
  log(line: string): void
}

export interface SetupOptions {
  dryRun: boolean
  answers: Partial<Record<string, string>>
}

export class Stop extends Error {}

const STEPS = [
  'Check Node.js',
  'Check the packages are installed',
  'Check you are signed in to Cloudflare',
  'Find or create the database',
  'Apply the database migrations',
  'Check which secrets are already set',
  'Ask for what only you know',
  'Make the random keys',
  'Build the app',
  'Deploy, sending only the secrets that are new',
  'Print the address and the next steps',
] as const

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function parseJson<Value>(text: string): Value | null {
  const start = text.search(/[[{]/)
  if (start === -1) return null
  try {
    return JSON.parse(text.slice(start)) as Value
  } catch {
    return null
  }
}

/** Runs the setup. Returns the deployed address, or null for a dry run. */
export async function setup(world: SetupWorld, options: SetupOptions): Promise<string | null> {
  const step = (index: number, detail?: string) => world.log(`\n${index + 1}. ${STEPS[index]}${detail ? ` (${detail})` : ''}`)

  if (options.dryRun) {
    world.log('Dry run: this lists what setup would do. It runs nothing and contacts nobody.')
    const commands: Array<string | null> = [
      `Needs Node.js ${MIN_NODE} or newer. This computer has ${world.nodeMajor}: ${world.nodeMajor >= MIN_NODE ? 'fine' : 'too old'}.`,
      `Needs npm ci to have run: ${world.hasPackages ? 'it has' : 'it has not'}.`,
      'Would run: wrangler whoami',
      `Would run: wrangler d1 list --json, then wrangler d1 create ${DATABASE} if no database is called ${DATABASE}.`,
      `Would run: wrangler d1 migrations apply ${DATABASE} --remote`,
      'Would run: wrangler secret list --format json',
      `Would ask for ${SECRETS.filter((secret) => !('random' in secret)).map((secret) => secret.name).join(', ')}, each only if it is not set yet.`,
      `Would make ${SECRETS.filter((secret) => 'random' in secret).map((secret) => secret.name).join(' and ')} from 32 random bytes each, only if not set yet.`,
      'Would run: vite build',
      'Would run: wrangler deploy --secrets-file <a temporary file, deleted straight after>',
      'Would print the address, the two Google redirect addresses and what to do next.',
    ]
    commands.forEach((line, index) => {
      step(index)
      if (line) world.log(`   ${line}`)
    })
    return null
  }

  try {
    step(0)
    if (world.nodeMajor < MIN_NODE) throw new Stop(`Backroom needs Node.js ${MIN_NODE} or newer. Install it from nodejs.org, then run npm run setup again.`)

    step(1)
    if (!world.hasPackages) throw new Stop('Run npm ci first, then npm run setup again.')

    step(2)
    const whoami = await world.wrangler(['whoami'])
    if (whoami.code !== 0 || /not authenticated|not logged in/i.test(whoami.output)) {
      throw new Stop('Sign in to Cloudflare first with: npx wrangler login. Then run npm run setup again.')
    }

    step(3)
    const list = await world.wrangler(['d1', 'list', '--json'])
    const databases = parseJson<Array<{ name: string; uuid: string }>>(list.output)
    if (list.code !== 0 || !databases) throw new Stop(`Could not list your databases:\n${list.output}`)
    if (databases.some((database) => database.name === DATABASE)) world.log(`   Using the database called ${DATABASE} that is already there.`)
    else {
      const created = await world.wrangler(['d1', 'create', DATABASE])
      if (created.code !== 0) throw new Stop(`Could not create the database:\n${created.output}`)
      world.log(`   Created a database called ${DATABASE}.`)
    }

    step(4)
    const migrated = await world.wrangler(['d1', 'migrations', 'apply', DATABASE, '--remote'])
    if (migrated.code !== 0) throw new Stop(`The migrations did not apply:\n${migrated.output}`)

    step(5)
    const listed = await world.wrangler(['secret', 'list', '--format', 'json'])
    // Before the first deploy there is no Worker, so nothing is set yet.
    const existing = new Set((listed.code === 0 ? (parseJson<Array<{ name: string }>>(listed.output) ?? []) : []).map((secret) => secret.name))
    world.log(existing.size === 0 ? '   None yet.' : `   Already set: ${[...existing].join(', ')}. They are kept as they are.`)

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
    const built = await world.build()
    if (built.code !== 0) throw new Stop(`The build failed:\n${built.output}`)

    step(9, Object.keys(values).length === 0 ? 'no new secrets' : `${Object.keys(values).length} new secrets`)
    const secretsFile = Object.keys(values).length > 0 ? await world.writeSecretsFile(values) : null
    let deployed: RunResult
    try {
      deployed = await world.wrangler(['deploy', ...(secretsFile ? ['--secrets-file', secretsFile.file] : [])])
    } finally {
      await secretsFile?.remove()
    }
    if (deployed.code !== 0) throw new Stop(`The deploy failed:\n${deployed.output}`)
    const address = deployed.output.match(/https:\/\/[\w.-]+\.workers\.dev/)?.[0] ?? null

    step(10)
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

export function realWorld(): SetupWorld {
  return {
    wrangler: (args) => wrangler(args, { echo: false }),
    build: () => vite(['build']),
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
      await writeFile(file, JSON.stringify(values), { mode: 0o600 })
      return { file, remove: () => rm(folder, { recursive: true, force: true }) }
    },
    randomKey: () => randomBytes(32).toString('hex'),
    nodeMajor: Number(process.versions.node.split('.')[0]),
    hasPackages: existsSync(path.join(repoRoot, 'node_modules', 'wrangler', 'package.json')),
    log: (line) => console.log(line),
  }
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2)
  const answers = Object.fromEntries(SECRETS.flatMap((secret) => ('flag' in secret && flag(secret.flag) ? [[secret.flag, flag(secret.flag)]] : [])))
  try {
    await setup(realWorld(), { dryRun: args.includes('--dry-run'), answers })
  } catch (error) {
    if (!(error instanceof Stop)) console.error(error)
    process.exit(1)
  }
}
