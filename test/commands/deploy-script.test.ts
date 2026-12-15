import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { deploy, type DeployWorld } from '../../scripts/deploy.ts'
import { readCopies, recordCopy } from '../../scripts/lib/copies.ts'
import { Stop } from '../../scripts/setup.ts'

interface Clone {
  copies?: string[]
  interactive?: boolean
  answers?: string[]
  configured?: { worker: string; database: string }
  migrationFails?: boolean
}

/** A clone of the repository and the Cloudflare account behind it, recording what `npm run deploy` did. */
function fakeClone(clone: Clone = {}) {
  const calls: string[][] = []
  const built: Array<string | null> = []
  const lines: string[] = []
  const answers = [...(clone.answers ?? [])]
  const world: DeployWorld = {
    async wrangler(args) {
      calls.push(args)
      if (args[1] === 'migrations' && clone.migrationFails) return { code: 1, output: '✘ [ERROR] Migration 0013_deployment.sql failed' }
      return { code: 0, output: args[0] === 'deploy' ? 'Deployed triggers\n  https://x.shop-name.workers.dev' : 'ok' }
    },
    build: async (name) => {
      built.push(name)
      return { code: 0, output: 'built' }
    },
    builtConfig: async () => (built.length > 0 ? 'dist/backroom/wrangler.json' : null),
    configured: async () => clone.configured ?? { worker: 'backroom', database: 'backroom' },
    copies: async () => clone.copies ?? [],
    ask: async (question) => {
      const answer = answers.shift()
      if (answer === undefined) throw new Error(`Asked with no answer left: ${question}`)
      return answer
    },
    interactive: clone.interactive ?? true,
    log: (line) => lines.push(line),
  }
  return { world, calls, built, lines }
}

describe('npm run deploy', () => {
  it('names the Worker and database first, then builds, migrates and deploys the copy wrangler.jsonc names', async () => {
    const { world, calls, built, lines } = fakeClone({ configured: { worker: 'shop', database: 'shop-db' } })
    await deploy(world, {})
    expect(lines[0]).toBe('Deploying the Worker shop with the database shop-db.')
    expect(built).toEqual([null])
    expect(calls).toEqual([['d1', 'migrations', 'apply', 'DB', '--remote'], ['deploy']])
  })

  it('updates a named copy with the same name in the build, the migrations and the deploy', async () => {
    const { world, calls, built, lines } = fakeClone()
    await deploy(world, { name: 'backroom-rehearsal' })
    expect(lines).toContain('Deploying the Worker backroom-rehearsal with the database backroom-rehearsal.')
    expect(built).toEqual(['backroom-rehearsal'])
    expect(calls).toEqual([
      ['d1', 'migrations', 'apply', 'backroom-rehearsal', '--remote', '--config', 'dist/backroom/wrangler.json'],
      ['deploy', '--name', 'backroom-rehearsal'],
    ])
  })

  it('takes the name from an exported BACKROOM_NAME and says so', async () => {
    const { world, built, lines } = fakeClone()
    await deploy(world, { envName: 'corner-shop' })
    expect(lines[0]).toBe('Copy: corner-shop, from BACKROOM_NAME in your environment.')
    expect(built).toEqual(['corner-shop'])
  })

  it('asks which copy when setup made named copies from this clone and no name was given', async () => {
    const { world, calls } = fakeClone({ copies: ['backroom', 'backroom-rehearsal'], answers: ['backroom-rehearsal'] })
    await deploy(world, {})
    expect(calls.at(-1)).toEqual(['deploy', '--name', 'backroom-rehearsal'])

    const live = fakeClone({ copies: ['backroom-rehearsal'], answers: ['backroom'] })
    await deploy(live.world, {})
    expect(live.calls.at(-1)).toEqual(['deploy'])

    const typo = fakeClone({ copies: ['backroom-rehearsal'], answers: ['backroom-rehersal'] })
    await expect(deploy(typo.world, {})).rejects.toBeInstanceOf(Stop)
    expect(typo.calls).toEqual([])
  })

  it('stops before touching anything when copies exist, no name was given and nobody can be asked', async () => {
    const { world, calls, built, lines } = fakeClone({ copies: ['backroom-rehearsal'], interactive: false })
    await expect(deploy(world, {})).rejects.toBeInstanceOf(Stop)
    expect(calls).toEqual([])
    expect(built).toEqual([])
    expect(lines.at(-1)).toContain('npm run deploy -- --name <name>')
  })

  it('refuses a bad name and deploys nothing when the migrations fail', async () => {
    const bad = fakeClone()
    await expect(deploy(bad.world, { name: 'Corner_Shop' })).rejects.toBeInstanceOf(Stop)
    expect(bad.calls).toEqual([])
    const failing = fakeClone({ migrationFails: true })
    await expect(deploy(failing.world, { name: 'corner-shop' })).rejects.toBeInstanceOf(Stop)
    expect(failing.calls.some((args) => args[0] === 'deploy')).toBe(false)
  })
})

describe('the record of copies', () => {
  it('keeps each name once, in a file outside the repository content', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'backroom-copies-'))
    try {
      const file = path.join(folder, '.wrangler', 'backroom-copies.json')
      expect(await readCopies(file)).toEqual([])
      await recordCopy('backroom-rehearsal', file)
      await recordCopy('backroom', file)
      await recordCopy('backroom-rehearsal', file)
      expect(await readCopies(file)).toEqual(['backroom', 'backroom-rehearsal'])
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })
})
