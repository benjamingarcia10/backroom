import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { repoRoot } from './run.ts'

/**
 * The names `npm run setup` deployed from this clone, kept under `.wrangler/`
 * (git-ignored), so `npm run deploy` can ask which copy to update instead of
 * silently updating the default one.
 */
export const COPIES_FILE = path.join(repoRoot, '.wrangler', 'backroom-copies.json')

export async function readCopies(file = COPIES_FILE): Promise<string[]> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { copies?: unknown }
    return Array.isArray(parsed.copies) ? parsed.copies.filter((name): name is string => typeof name === 'string') : []
  } catch {
    return []
  }
}

export async function recordCopy(name: string, file = COPIES_FILE): Promise<void> {
  const copies = [...new Set([...(await readCopies(file)), name])].toSorted()
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify({ copies }, null, 2)}\n`)
}
