import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { devVars } from '../../scripts/dev-vars.ts'
import { localKeys } from '../../scripts/lib/local-keys.ts'
import { localSecrets } from '../../scripts/lib/local-server.ts'
import { repoRoot } from '../../scripts/lib/run.ts'
import { configurationProblem, keyProblem, PUBLIC_KEYS } from '../../src/shared/keys.ts'

const run = promisify(execFile)

const read = (text: string, name: string) => text.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1]

describe('the example secrets file', () => {
  it('carries no value at all, so nothing in the repository can end up in a deployment', async () => {
    const example = await readFile(path.join(repoRoot, '.dev.vars.example'), 'utf8')
    const assigned = example.split(/\r?\n/).filter((line) => /^[A-Z_]+=/.test(line))
    expect(assigned).toEqual(['OWNER_EMAIL=', 'GOOGLE_CLIENT_ID=', 'GOOGLE_CLIENT_SECRET=', 'SESSION_KEY=', 'TOKEN_KEY='])
  })

  // CI checks out one commit, so it has no history to read.
  it.skipIf(Boolean(process.env.CI))('has never held a key the Worker would accept: every value in its history is refused', async () => {
    const { stdout } = await run('git', ['log', '-p', '--all', '--format=', '--', '.dev.vars.example'], { cwd: repoRoot })
    const past = [...stdout.matchAll(/^[+-](?:SESSION_KEY|TOKEN_KEY)=(.+)$/gm)].map((match) => match[1] ?? '')
    expect(past.length).toBeGreaterThan(0)
    for (const value of past) {
      expect(PUBLIC_KEYS, value).toContain(value)
      expect(keyProblem(value), value).toBe('placeholder')
    }
  })
})

describe('npm run dev-vars', () => {
  it('makes a new .dev.vars with two different random keys and the local stand-ins', () => {
    const first = devVars(null)
    const second = devVars(null)
    expect(first.made).toEqual(['SESSION_KEY', 'TOKEN_KEY'])
    expect(read(first.text, 'SESSION_KEY')).toMatch(/^[0-9a-f]{64}$/)
    expect(read(first.text, 'SESSION_KEY')).not.toBe(read(first.text, 'TOKEN_KEY'))
    expect(read(first.text, 'SESSION_KEY')).not.toBe(read(second.text, 'SESSION_KEY'))
    expect(read(first.text, 'OWNER_EMAIL')).toBe('owner@example.com')
    expect(read(first.text, 'GOOGLE_API_BASE')).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  })

  it('keeps a file that is fine, and replaces only a key that is missing, short or an old example value', () => {
    const fine = devVars(null).text
    expect(devVars(fine)).toEqual({ text: fine, made: [], replaced: false })

    const old = 'OWNER_EMAIL=me@example.com\nSESSION_KEY=local-session-key-change-me\nGOOGLE_API_BASE=http://127.0.0.1:5199\n'
    const fixed = devVars(old, () => 'n'.repeat(64))
    expect(fixed.made).toEqual(['SESSION_KEY', 'TOKEN_KEY'])
    expect(fixed.replaced).toBe(true)
    expect(fixed.text).toBe(`OWNER_EMAIL=me@example.com\nSESSION_KEY=${'n'.repeat(64)}\nGOOGLE_API_BASE=http://127.0.0.1:5199\nTOKEN_KEY=${'n'.repeat(64)}\n`)
  })
})

describe('the keys of local test servers', () => {
  it('are made at random once per checkout, kept outside the repository content, and pass the Worker’s rule', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'backroom-keys-'))
    try {
      const file = path.join(folder, 'state', 'local-keys.json')
      const first = localKeys(file)
      expect(configurationProblem(first)).toBeNull()
      expect(localKeys(file)).toEqual(first)
      expect(localKeys(path.join(folder, 'other', 'local-keys.json'))).not.toEqual(first)
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
    expect(configurationProblem(localSecrets)).toBeNull()
    const ignored = await run('git', ['check-ignore', '.wrangler/local-keys.json', '.dev.vars'], { cwd: repoRoot })
    expect(ignored.stdout.trim().split(/\r?\n/)).toEqual(['.wrangler/local-keys.json', '.dev.vars'])
  })
})
