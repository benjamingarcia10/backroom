import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'

export const repoRoot = path.resolve(import.meta.dirname, '../..')

const require = createRequire(import.meta.url)

/** Resolves a dependency's command line entry, so scripts never depend on a shell finding `npx`. */
export function binPath(packageName: string, binName = packageName): string {
  const manifestPath = require.resolve(`${packageName}/package.json`)
  const manifest = require(manifestPath) as { bin?: string | Record<string, string> }
  const relative = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[binName]
  if (!relative) throw new Error(`${packageName} has no "${binName}" command`)
  return path.resolve(path.dirname(manifestPath), relative)
}

export interface RunResult {
  code: number
  output: string
}

export interface RunOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  /** Copies the child's output to this process as it arrives. */
  echo?: boolean
}

/** Runs a Node program to completion and collects everything it printed. */
export function runNode(script: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
  return collect(spawnNode(script, args, options), options.echo ?? false)
}

export function spawnNode(script: string, args: string[], options: RunOptions = {}): ChildProcess {
  return spawn(process.execPath, [script, ...args], {
    cwd: options.cwd ?? repoRoot,
    env: { ...process.env, WRANGLER_HIDE_BANNER: 'true', FORCE_COLOR: '0', ...options.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function collect(child: ChildProcess, echo: boolean): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    let output = ''
    const onData = (chunk: Buffer) => {
      output += chunk.toString()
      if (echo) process.stdout.write(chunk)
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? 1, output }))
  })
}

export function wrangler(args: string[], options: RunOptions = {}): Promise<RunResult> {
  return runNode(binPath('wrangler'), args, options)
}

export function vite(args: string[], options: RunOptions = {}): Promise<RunResult> {
  return runNode(binPath('vite'), args, options)
}

/** Reads `--name value` and `--name=value` from a script's arguments. */
export function flag(name: string, argv: string[] = process.argv.slice(2)): string | undefined {
  const inline = argv.find((arg) => arg.startsWith(`--${name}=`))
  if (inline) return inline.slice(name.length + 3)
  const index = argv.indexOf(`--${name}`)
  return index === -1 ? undefined : argv[index + 1]
}

export async function waitForHttp(url: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.ok) return
      lastError = new Error(`${url} answered ${response.status}`)
    } catch (error) {
      lastError = error
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`${url} did not come up in ${timeoutMs} ms`, { cause: lastError })
}

/** Stops a child and everything it started. On Windows a plain kill leaves the Worker runtime behind. */
export function stopTree(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.pid === undefined) return resolve()
    child.once('close', () => resolve())
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      child.kill('SIGTERM')
    }
  })
}
