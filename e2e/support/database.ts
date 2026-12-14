import { APP_URL } from '../../playwright.config.ts'
import { demo } from '../../scripts/fixtures/demo.ts'
import { statements } from '../../scripts/seed.ts'

/**
 * The test server is a local Worker runtime, which serves a SQL endpoint for
 * its own database. A deployed Worker has no such endpoint, so the app itself
 * carries nothing that could wipe a real business.
 */
const SQL_ENDPOINT = `${APP_URL}/cdn-cgi/local/explorer/api/d1/database/DB/raw`

interface SqlAnswer {
  success: boolean
  errors?: unknown
  result?: Array<{ results: { columns: string[]; rows: unknown[][] } }>
}

export async function sql(statement: string): Promise<unknown[][]> {
  const response = await fetch(SQL_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sql: statement }),
  })
  const answer = (await response.json()) as SqlAnswer
  if (!response.ok || !answer.success) throw new Error(`SQL failed: ${statement.slice(0, 120)}\n${JSON.stringify(answer.errors)}`)
  return answer.result?.at(-1)?.results.rows ?? []
}

const fixtures = { demo: () => statements(demo), empty: () => [] }

/**
 * Empties every table, then loads a fixture. `empty` is a deployment nobody
 * has set up. Everyone is signed out afterwards, because sessions are rows too.
 * Inside a test file, prefer `test.use({ startFrom: 'demo' })`, which runs
 * this before the sign-in.
 */
export type FixtureName = keyof typeof fixtures

export async function resetDatabase(fixture: FixtureName): Promise<void> {
  const tables = await sql(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY rowid DESC",
  )
  // Newest tables first, so a table is emptied before the tables it points at.
  await sql(tables.map(([name]) => `DELETE FROM "${String(name)}";`).join('\n'))
  const seed = fixtures[fixture]()
  if (seed.length > 0) await sql(seed.join('\n'))
}
