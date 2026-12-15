import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

async function tableNames(): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
  ).all<{ name: string }>()
  return results.map((row) => row.name)
}

function insert(id: number) {
  return env.DB.prepare("INSERT INTO business (id, name, time_zone) VALUES (?, 'Test Shop', 'UTC')").bind(id).run()
}

describe('migrations', () => {
  it('apply to an empty D1, every one of them', async () => {
    expect(await tableNames()).not.toContain('business')
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)

    const applied = await env.DB.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{ name: string }>()
    expect(applied.results.map((row) => row.name)).toEqual(env.TEST_MIGRATIONS.map((m) => m.name))
    expect(await tableNames()).toEqual(
      expect.arrayContaining([
        'business',
        'location',
        'location_hours',
        'person',
        'session',
        'audit_event',
        'shift_template',
        'special_day',
        'schedule_week',
        'shift',
        'announcement',
        'announcement_ack',
        'handbook_page',
        'availability_rule',
        'time_off',
        'checklist_template',
        'checklist_item',
        'checklist_run',
        'checklist_run_item',
        'recurring_task',
        'task',
        'trade',
        'log_field',
        'log_entry',
        'device',
        'calendar_account',
        'calendar_link',
        'calendar_event',
        'sync_outbox',
      ]),
    )
  })

  it('apply a second time without changing anything', async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
    const before = await tableNames()
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
    expect(await tableNames()).toEqual(before)
  })

  it('hold one business row at most', async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
    await insert(1)
    await expect(insert(2)).rejects.toThrow()
  })
})
