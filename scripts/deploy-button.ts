/**
 * Points the README's Deploy to Cloudflare button at your public copy of the
 * repository. The button needs a public GitHub address, and the README holds
 * the only copy of it, so this is the one place to change.
 *
 *   npm run deploy-button -- https://github.com/your-name/backroom
 */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { repoRoot } from './lib/run.ts'

const BUTTON = /(https:\/\/deploy\.workers\.cloudflare\.com\/\?url=)(https:\/\/github\.com\/[^)\s]+)/
const REPOSITORY = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/

/** The README with its button pointed at `url`. Throws when the address is not a GitHub repository or the README has no button. */
export function withRepositoryUrl(readme: string, url: string): string {
  const clean = url.trim().replace(/\.git$/, '').replace(/\/$/, '')
  if (!REPOSITORY.test(clean)) throw new Error(`"${url}" is not a GitHub repository address such as https://github.com/your-name/backroom.`)
  if (!BUTTON.test(readme)) throw new Error('The README has no Deploy to Cloudflare button to point.')
  return readme.replace(BUTTON, `$1${clean}`)
}

export const buttonRepository = (readme: string) => BUTTON.exec(readme)?.[2] ?? null

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  const url = process.argv[2]
  if (!url) {
    console.error('Usage: npm run deploy-button -- https://github.com/your-name/backroom')
    process.exit(2)
  }
  const file = path.join(repoRoot, 'README.md')
  try {
    await writeFile(file, withRepositoryUrl(await readFile(file, 'utf8'), url))
    console.log(`The Deploy to Cloudflare button in README.md now points at ${url}. Commit and push README.md.`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}
