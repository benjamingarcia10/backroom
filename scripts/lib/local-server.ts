import type { ChildProcess } from 'node:child_process'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { localKeys } from './local-keys.ts'
import { FAKE_GOOGLE_PORT } from './ports.ts'
import { binPath, repoRoot, runNode, spawnNode, vite, waitForHttp, wrangler } from './run.ts'

/** Stand-ins for what a deployment is told. None of them guards anything real, and none is a key. */
export const localStandIns = {
  OWNER_EMAIL: 'owner@example.com',
  GOOGLE_CLIENT_ID: 'local-client-id',
  GOOGLE_CLIENT_SECRET: 'local-client-secret',
} as const

/** The secrets of the local servers that tests and probes start. The two keys are this checkout's own, made at random. */
export const localSecrets = { ...localStandIns, ...localKeys() }

export const DEFAULT_FAKE_GOOGLE = `http://127.0.0.1:${FAKE_GOOGLE_PORT}`

function must(step: string, result: { code: number; output: string }) {
  if (result.code !== 0) throw new Error(`${step} failed with exit code ${result.code}\n${result.output}`)
}

/** Deletes a local state folder and rebuilds it from the migrations, and from a fixture when one is named. */
export async function freshState(stateDir: string, fixture?: string): Promise<void> {
  const absolute = path.resolve(repoRoot, stateDir)
  await rm(absolute, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  must('Migrating', await wrangler(['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', absolute]))
  if (fixture) {
    must(
      'Seeding',
      await runNode(path.join(repoRoot, 'scripts/seed.ts'), ['--fixture', fixture, '--persist-to', absolute]),
    )
  }
}

export async function build(mode = 'production'): Promise<void> {
  must('Building', await vite(['build', '--mode', mode]))
}

/** Serves the built app on a fixed port, the way a deployed Worker would. Resolves once it answers. */
export async function startPreview(options: {
  port: number
  stateDir: string
  /** Where the fake Google server listens. */
  googleBase?: string
}): Promise<ChildProcess> {
  const child = spawnNode(binPath('vite'), ['preview', '--port', String(options.port), '--strictPort', '--host', '127.0.0.1'], {
    env: {
      ...localSecrets,
      GOOGLE_API_BASE: options.googleBase ?? DEFAULT_FAKE_GOOGLE,
      BACKROOM_STATE_DIR: path.resolve(repoRoot, options.stateDir),
      // Browser tests reset the database through the local explorer, which only a local server has.
      X_LOCAL_EXPLORER: 'true',
    },
  })
  let output = ''
  child.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString()))
  child.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString()))
  try {
    await Promise.race([
      waitForHttp(`http://127.0.0.1:${options.port}/api/health`),
      new Promise<never>((_, reject) =>
        child.once('exit', (code) => reject(new Error(`The preview server stopped with exit code ${code}\n${output}`))),
      ),
    ])
  } catch (error) {
    child.kill()
    throw error
  }
  return child
}
