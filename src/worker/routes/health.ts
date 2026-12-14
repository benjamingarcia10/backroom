import type { HealthResponse } from '../../shared/api.ts'
import { router } from '../app.ts'
import { allow } from '../auth/guard.ts'

export const health = router().get('/', allow({ public: true }), async (c) => {
  const body: HealthResponse = { ok: true, migrations: await appliedMigrations(c.env.DB) }
  return c.json(body)
})

async function appliedMigrations(db: D1Database): Promise<number> {
  // A database that has never been migrated has no d1_migrations table yet.
  const tracked = await db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations'")
    .first()
  if (!tracked) return 0
  const row = await db.prepare('SELECT count(*) AS applied FROM d1_migrations').first<{ applied: number }>()
  return row?.applied ?? 0
}
