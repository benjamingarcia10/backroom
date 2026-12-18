import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { loadWorkplace } from '../../src/worker/workplace.ts'
import { database } from '../../src/worker/db/client.ts'

it('offers a usual shift saved before shifts had days on every day', async () => {
  await applyD1Migrations(
    env.DB,
    env.TEST_MIGRATIONS.filter((migration) => migration.name < '0017'),
  )
  await env.DB.prepare("INSERT INTO shift_template (id, name, starts, ends) VALUES ('old', 'Morning', 540, 780)").run()

  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)

  const { shiftTemplates } = await loadWorkplace(database(env))
  expect(shiftTemplates).toEqual([
    { id: 'old', name: 'Morning', locationId: null, starts: 540, ends: 780, weekdays: [0, 1, 2, 3, 4, 5, 6] },
  ])
})
