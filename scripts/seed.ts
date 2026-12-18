/**
 * Loads a fixture into the local D1 database.
 *
 *   npm run seed -- --fixture demo
 *   npm run seed -- --fixture demo --persist-to .wrangler/e2e
 *
 * Seeding is repeatable. Every row has a fixed id and is written with an
 * upsert, so a second run changes nothing. The schedule is placed in the
 * current week, so a run in a later week moves the demo shifts there.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { demo } from './fixtures/demo.ts'
import type { Fixture } from './fixtures/types.ts'
import { weekIdOf } from '../src/shared/schedule.ts'
import { EVERY_DAY, weekdayMask } from '../src/shared/tasks.ts'
import { addDays, todayIn, weekStartOf, type IsoDate } from '../src/shared/time.ts'
import { flag, wrangler } from './lib/run.ts'

const fixtures: Record<string, Fixture> = { demo }

type Value = string | number | null

function literal(value: Value): string {
  if (value === null) return 'NULL'
  if (typeof value === 'number') return String(value)
  return `'${value.replaceAll("'", "''")}'`
}

function upsert(table: string, key: string[], row: Record<string, Value>): string {
  const columns = Object.keys(row)
  const updates = columns.filter((column) => !key.includes(column)).map((column) => `${column} = excluded.${column}`)
  const conflict = updates.length > 0 ? `DO UPDATE SET ${updates.join(', ')}` : 'DO NOTHING'
  return `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((column) => literal(row[column] ?? null)).join(', ')}) ON CONFLICT (${key.join(', ')}) ${conflict};`
}

/** Each feature appends its own statements here, after the tables it depends on. */
export function statements(fixture: Fixture, today: IsoDate = todayIn(fixture.business.timeZone)): string[] {
  const sql: string[] = []
  const { business } = fixture

  sql.push(
    upsert('business', ['id'], {
      id: 1,
      name: business.name,
      time_zone: business.timeZone,
      week_start: business.weekStart,
      pay_period: business.payPeriod,
      pay_period_anchor: business.payPeriodAnchor,
      modules: JSON.stringify(business.modules),
    }),
  )

  fixture.locations.forEach((location, position) => {
    sql.push(upsert('location', ['id'], { id: location.id, name: location.name, address: location.address, position }))
    sql.push(`DELETE FROM location_hours WHERE location_id = ${literal(location.id)};`)
    for (const hours of location.hours) {
      sql.push(upsert('location_hours', ['location_id', 'weekday'], { location_id: location.id, ...hours }))
    }
  })

  for (const person of fixture.people) {
    sql.push(
      upsert('person', ['id'], {
        id: person.id,
        email: person.email,
        display_name: person.displayName,
        role: person.role,
        state: person.state,
      }),
    )
  }

  ;(fixture.shiftTemplates ?? []).forEach(({ weekdays, ...template }, position) => {
    sql.push(upsert('shift_template', ['id'], { ...template, weekdays: weekdays ? weekdayMask(weekdays) : EVERY_DAY, position }))
  })

  const thisWeek = weekStartOf(today, business.weekStart)
  const shiftsSeeded: Array<{ id: string; personId: string; date: IsoDate; locationId: string }> = []
  ;(fixture.schedule ?? []).forEach((week, weekIndex) => {
    const weekStart = addDays(thisWeek, week.week * 7)
    const weekId = weekIdOf(week.locationId, weekStart)
    sql.push(
      upsert('schedule_week', ['id'], {
        id: weekId,
        location_id: week.locationId,
        week_start: weekStart,
        state: week.state,
        published_at: week.state === 'published' ? `${thisWeek}T12:00:00.000Z` : null,
      }),
    )
    week.shifts.forEach((shift, index) => {
      shiftsSeeded.push({ id: `shift-demo-${weekIndex}-${index}`, personId: shift.personId, date: addDays(weekStart, shift.day), locationId: week.locationId })
      sql.push(
        upsert('shift', ['id'], {
          id: `shift-demo-${weekIndex}-${index}`,
          week_id: weekId,
          person_id: shift.personId,
          date: addDays(weekStart, shift.day),
          starts: shift.starts,
          ends: shift.ends,
          note: shift.note ?? null,
        }),
      )
    })
  })

  for (const post of fixture.announcements ?? []) {
    sql.push(
      upsert('announcement', ['id'], {
        id: post.id,
        title: post.title,
        body: post.body,
        pinned: post.pinned ? 1 : 0,
        expires_on: null,
        author_person_id: post.authorId,
        created_at: post.postedAt,
        updated_at: post.postedAt,
      }),
    )
    for (const personId of [post.authorId, ...post.readBy]) {
      sql.push(upsert('announcement_ack', ['announcement_id', 'person_id'], { announcement_id: post.id, person_id: personId, at: post.postedAt }))
    }
  }

  fixture.handbook?.forEach((page, position) => {
    sql.push(upsert('handbook_page', ['id'], { id: page.id, title: page.title, body: page.body, position }))
  })

  ;(fixture.checklists ?? []).forEach((checklist, position) => {
    sql.push(
      upsert('checklist_template', ['id'], {
        id: checklist.id,
        location_id: checklist.locationId,
        name: checklist.name,
        weekdays: weekdayMask(checklist.weekdays),
        position,
      }),
    )
    sql.push(`DELETE FROM checklist_item WHERE template_id = ${literal(checklist.id)};`)
    checklist.items.forEach((label, index) => {
      sql.push(upsert('checklist_item', ['id'], { id: `${checklist.id}-${index}`, template_id: checklist.id, label, position: index }))
    })
  })

  for (const repeat of fixture.recurringTasks ?? []) {
    sql.push(
      upsert('recurring_task', ['id'], {
        id: repeat.id,
        location_id: repeat.locationId,
        title: repeat.title,
        weekdays: weekdayMask(repeat.weekdays),
      }),
    )
  }

  for (const task of fixture.tasks ?? []) {
    const date = addDays(today, task.offset)
    const shiftId = task.personId ? shiftsSeeded.find((row) => row.personId === task.personId && row.date === date && row.locationId === task.locationId)?.id : undefined
    sql.push(
      upsert('task', ['id'], { id: task.id, location_id: task.locationId, date, title: task.title, shift_id: shiftId ?? null }),
    )
  }

  ;(fixture.logFields ?? []).forEach((field, position) => {
    sql.push(
      upsert('log_field', ['id'], {
        id: field.id,
        label: field.label,
        kind: field.kind,
        required: field.required ? 1 : 0,
        min: field.min ?? null,
        max: field.max ?? null,
        position,
        archived_at: null,
      }),
    )
  })

  for (const entry of fixture.logEntries ?? []) {
    sql.push(
      upsert('log_entry', ['id'], {
        id: entry.id,
        field_id: entry.fieldId,
        date: addDays(today, entry.offset),
        person_id: entry.personId,
        location_id: entry.locationId,
        value: JSON.stringify(entry.value),
        updated_by: entry.personId,
      }),
    )
  }

  return sql
}

async function main() {
  const name = flag('fixture') ?? 'demo'
  const fixture = fixtures[name]
  if (!fixture) {
    console.error(`Unknown fixture "${name}". Choose one of: ${Object.keys(fixtures).join(', ')}`)
    process.exit(1)
  }

  const folder = await mkdtemp(path.join(tmpdir(), 'backroom-seed-'))
  const file = path.join(folder, 'seed.sql')
  try {
    await writeFile(file, statements(fixture).join('\n'))
    const persistTo = flag('persist-to') ?? process.env.BACKROOM_STATE_DIR
    const result = await wrangler(
      ['d1', 'execute', 'DB', '--local', '--yes', '--file', file, ...(persistTo ? ['--persist-to', persistTo] : [])],
      { echo: false },
    )
    if (result.code !== 0) {
      console.error(result.output)
      process.exit(result.code)
    }
    console.log(
      `Seeded "${name}": ${fixture.business.name}, ${fixture.locations.length} locations, ${fixture.people.length} people.`,
    )
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

if (import.meta.main) await main()
