/**
 * `npm run dev-vars`, which `npm run dev` runs first: makes `.dev.vars` for
 * local development, with a SESSION_KEY and TOKEN_KEY made at random on this
 * computer. No key is ever copied from the repository, so no two clones, and
 * no deployment, share one.
 *
 * Run again, it keeps a `.dev.vars` that is fine as it is, and replaces only
 * a key that is missing, shorter than 32 characters or an old example value.
 */
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { KEY_SECRETS, keyProblem } from '../src/shared/keys.ts'
import { DEFAULT_FAKE_GOOGLE, localStandIns } from './lib/local-server.ts'
import { newKey } from './lib/local-keys.ts'
import { repoRoot } from './lib/run.ts'

const HEADER = [
  '# Local development only. Made by `npm run dev-vars`; never commit this file.',
  '# The owner email is the account that can run the first-time setup. Sign-in',
  '# goes to the fake Google server that `npm run dev` starts; remove',
  '# GOOGLE_API_BASE and put your own OAuth client here to use the real Google.',
]

export interface DevVarsResult {
  text: string
  /** The keys this run made, in order. */
  made: string[]
  /** Whether a key that was already there was replaced, which leaves a local database bound to the old one. */
  replaced: boolean
}

/** The `.dev.vars` text to write: a new file when there is none, otherwise the same file with only unusable keys replaced. */
export function devVars(existing: string | null, key: () => string = newKey): DevVarsResult {
  const lines =
    existing === null
      ? [...HEADER, ...Object.entries(localStandIns).map(([name, value]) => `${name}=${value}`), `GOOGLE_API_BASE=${DEFAULT_FAKE_GOOGLE}`, '']
      : existing.split(/\r?\n/)
  const made: string[] = []
  let replaced = false
  for (const secret of KEY_SECRETS) {
    const index = lines.findIndex((line) => line.startsWith(`${secret}=`))
    const value = index === -1 ? undefined : lines[index]?.slice(secret.length + 1).trim()
    if (keyProblem(value) === null) continue
    made.push(secret)
    if (index === -1) lines.splice(lines.at(-1) === '' ? lines.length - 1 : lines.length, 0, `${secret}=${key()}`)
    else {
      lines[index] = `${secret}=${key()}`
      replaced ||= Boolean(value)
    }
  }
  return { text: lines.join('\n'), made, replaced }
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  const file = path.join(repoRoot, '.dev.vars')
  const existing = existsSync(file) ? await readFile(file, 'utf8') : null
  const result = devVars(existing)
  if (result.made.length > 0) {
    await writeFile(file, result.text, { mode: 0o600 })
    console.log(`${existing === null ? 'Made .dev.vars' : 'Updated .dev.vars'} with a new random ${result.made.join(' and ')}.`)
    if (result.replaced) {
      console.log('The old value was an example or too short, which the Worker now refuses. Your local database is still bound to it; release it with:')
      console.log('  npx wrangler d1 execute DB --local --command "DELETE FROM deployment"')
    }
  }
}
