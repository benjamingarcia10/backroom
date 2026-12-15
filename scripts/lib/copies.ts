import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { repoRoot } from './run.ts'

/**
 * The copies `npm run setup` deployed from this clone, with the database each
 * uses, kept under `.wrangler/` (git-ignored), so `npm run deploy` can ask
 * which copy to update instead of silently updating the default one, and
 * migrates the database that copy really uses.
 */
export const COPIES_FILE = path.join(repoRoot, '.wrangler', 'backroom-copies.json')

export interface Copy {
  name: string
  database: string
}

export async function readCopies(file = COPIES_FILE): Promise<Copy[]> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { copies?: unknown }
    if (!Array.isArray(parsed.copies)) return []
    return parsed.copies.flatMap((entry: unknown): Copy[] => {
      if (typeof entry === 'string') return [{ name: entry, database: entry }]
      const { name, database } = (entry ?? {}) as Partial<Copy>
      return typeof name === 'string' ? [{ name, database: typeof database === 'string' ? database : name }] : []
    })
  } catch {
    return []
  }
}

export async function recordCopy(copy: Copy, file = COPIES_FILE): Promise<void> {
  const copies = [...(await readCopies(file)).filter((each) => each.name !== copy.name), copy].toSorted((a, b) => a.name.localeCompare(b.name))
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify({ copies }, null, 2)}\n`)
}
