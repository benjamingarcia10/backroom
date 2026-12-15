import { randomBytes } from 'node:crypto'
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { configurationProblem, type KeySecret } from '../../src/shared/keys.ts'
import { repoRoot } from './run.ts'

export type LocalKeys = Record<KeySecret, string>

export const LOCAL_KEYS_FILE = path.join(repoRoot, '.wrangler', 'local-keys.json')

export const newKey = (): string => randomBytes(32).toString('hex')

function read(file: string): LocalKeys | null {
  try {
    const keys = JSON.parse(readFileSync(file, 'utf8')) as Partial<LocalKeys>
    return configurationProblem(keys) ? null : (keys as LocalKeys)
  } catch {
    return null
  }
}

/**
 * This checkout's own SESSION_KEY and TOKEN_KEY for the local servers that
 * tests and probes start, made at random the first time and kept under
 * `.wrangler/` (git-ignored). The test runner, the browser tests and the
 * server they start are separate processes that must agree on the keys, so
 * they are made once and linked into place: of several first runs at once,
 * one file wins whole and the rest read it. A file that is there is never
 * replaced, since another process may already hold its keys.
 */
export function localKeys(file = LOCAL_KEYS_FILE): LocalKeys {
  const existing = read(file)
  if (existing) return existing
  mkdirSync(path.dirname(file), { recursive: true })
  const draft = `${file}.${process.pid}.${randomBytes(4).toString('hex')}`
  writeFileSync(draft, JSON.stringify({ SESSION_KEY: newKey(), TOKEN_KEY: newKey() }), { mode: 0o600 })
  try {
    linkSync(draft, file)
  } catch {
    // Another process linked its own first; that one is read below.
  } finally {
    rmSync(draft, { force: true })
  }
  const made = read(file)
  if (!made) throw new Error(`The local keys file at ${file} cannot be read. Delete it and run this again.`)
  return made
}
