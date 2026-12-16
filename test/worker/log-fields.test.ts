import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { LogEntrySaved, LogFieldSaved, LogFieldsResponse } from '../../src/shared/api.ts'
import { TIMES_ONE_AT_A_TIME } from '../../src/shared/log.ts'
import { todayIn, zonedInstant } from '../../src/shared/time.ts'
import { auditActions, call, cookieFor, errorCode, migrate, seedBusiness } from './support.ts'

const MAIN = 'loc-main'
const today = todayIn('America/Chicago')
const staffId = 'per-staff@example.com'

let manager: string | undefined
let staff: string | undefined

async function addField(body: Record<string, unknown>) {
  const response = await call('/api/log/fields', { method: 'POST', cookie: manager, body })
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(201)
  return ((await response.json()) as LogFieldSaved).field
}

const save = (fieldId: string, value: unknown, cookie = staff) =>
  call('/api/log/entries', { method: 'PUT', cookie, body: { fieldId, locationId: MAIN, date: today, value } })

async function refusedWith(response: Response) {
  expect(response.status).toBe(400)
  expect(await errorCode(response)).toBe('invalid')
  const body: { error: { fields?: Record<string, string> } } = await response.json()
  return body.error.fields?.value
}

async function saved(response: Response) {
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(200)
  return ((await response.json()) as LogEntrySaved).entry
}

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  manager = await cookieFor('manager')
  staff = await cookieFor('staff')
  await env.DB.prepare("INSERT INTO location (id, name, position) VALUES ('loc-main', 'Main Street', 0)").run()
  await env.DB.batch([
    env.DB.prepare("INSERT INTO schedule_week (id, location_id, week_start, state) VALUES ('wk', 'loc-main', ?, 'published')").bind(today),
    env.DB.prepare("INSERT INTO shift (id, week_id, person_id, date, starts, ends) VALUES ('shift-staff', 'wk', ?, ?, 0, 1439)").bind(staffId, today),
  ])
})

describe('a field definition', () => {
  it('is added by a manager with a kind, and listed in order', async () => {
    await addField({ label: 'First count', kind: 'number' })
    await addField({ label: 'A note', kind: 'text' })
    const list: LogFieldsResponse = await (await call('/api/log/fields', { cookie: manager })).json()
    expect(list.fields.map((field) => [field.label, field.kind])).toEqual([
      ['First count', 'number'],
      ['A note', 'text'],
    ])
    expect(await auditActions()).toContain('log_field.added')
  })

  it('is refused to staff', async () => {
    const response = await call('/api/log/fields', { method: 'POST', cookie: staff, body: { label: 'Mine', kind: 'text' } })
    expect(response.status).toBe(403)
  })

  it('needs a name, a known kind, and a range in order', async () => {
    const noName = await call('/api/log/fields', { method: 'POST', cookie: manager, body: { label: ' ', kind: 'text' } })
    expect(noName.status).toBe(400)
    const badKind = await call('/api/log/fields', { method: 'POST', cookie: manager, body: { label: 'Colour', kind: 'colour' } })
    expect(badKind.status).toBe(400)
    const backwards = await call('/api/log/fields', { method: 'POST', cookie: manager, body: { label: 'Backwards', kind: 'number', min: 10, max: 1 } })
    expect(backwards.status).toBe(400)
    const body: { error: { fields: Record<string, string> } } = await backwards.json()
    expect(body.error.fields.max).toBe('Make the highest value at least the lowest.')
  })

  it('may not share its name with another active field', async () => {
    await addField({ label: 'Twice', kind: 'text' })
    const again = await call('/api/log/fields', { method: 'POST', cookie: manager, body: { label: 'twice', kind: 'number' } })
    expect(again.status).toBe(409)
    expect(await errorCode(again)).toBe('duplicate')
  })

  it('keeps a range only on a number field', async () => {
    const field = await addField({ label: 'Ranged note', kind: 'text', min: 1, max: 5 })
    expect(field).toMatchObject({ min: null, max: null })
  })
})

describe('an entry', () => {
  it('in a number field takes a number within the range, and refuses text', async () => {
    const field = await addField({ label: 'Count in range', kind: 'number', min: 0, max: 100 })
    expect((await saved(await save(field.id, 42.5)))?.value).toBe(42.5)
    expect(await refusedWith(await save(field.id, 'forty'))).toBe('Enter a number, such as 12 or 4.5.')
    expect(await refusedWith(await save(field.id, 101))).toBe('Enter a number from 0 to 100.')
    expect(await refusedWith(await save(field.id, -1))).toBe('Enter a number from 0 to 100.')
    expect(await refusedWith(await save(field.id, true))).toBe('Enter a number, such as 12 or 4.5.')
  })

  it('in a number field with only a lowest value says so', async () => {
    const field = await addField({ label: 'Count from one', kind: 'number', min: 1 })
    expect(await refusedWith(await save(field.id, 0))).toBe('Enter 1 or more.')
  })

  it('in a text field takes a note up to 500 characters, trimmed', async () => {
    const field = await addField({ label: 'Note', kind: 'text' })
    expect((await saved(await save(field.id, '  All quiet.  ')))?.value).toBe('All quiet.')
    expect(await refusedWith(await save(field.id, 'x'.repeat(501)))).toBe('Keep this under 500 characters.')
    expect(await refusedWith(await save(field.id, 12))).toBe('Write a note.')
  })

  it('in a yes or no field takes true or false only', async () => {
    const field = await addField({ label: 'Done', kind: 'yes_no' })
    expect((await saved(await save(field.id, false)))?.value).toBe(false)
    expect(await refusedWith(await save(field.id, 'yes'))).toBe('Choose yes or no.')
  })

  it('in a times field takes no list: moments are added and taken off one at a time', async () => {
    const field = await addField({ label: 'Moments', kind: 'times' })
    expect(await refusedWith(await save(field.id, ['2026-03-08T15:04:00Z']))).toBe(TIMES_ONE_AT_A_TIME)
    expect(await refusedWith(await save(field.id, ['half past three']))).toBe(TIMES_ONE_AT_A_TIME)
  })

  it('in a times field keeps at most 48 moments', async () => {
    const field = await addField({ label: 'Many moments', kind: 'times' })
    const stamp = (minute: number) =>
      call('/api/log/stamps', { method: 'POST', cookie: staff, body: { fieldId: field.id, locationId: MAIN, date: today, at: new Date(zonedInstant(today, 0, 'America/Chicago').getTime() + minute * 1000).toISOString() } })
    for (let minute = 0; minute < 48; minute++) expect((await stamp(minute)).status).toBe(200)
    const over = await stamp(48)
    expect(over.status).toBe(400)
    const body: { error: { fields?: Record<string, string> } } = await over.json()
    expect(body.error.fields?.at).toBe('Keep this under 48 times.')
  })

  it('is cleared by an empty value, unless its field is required', async () => {
    const optional = await addField({ label: 'Optional', kind: 'text' })
    await saved(await save(optional.id, 'Something'))
    expect(await saved(await save(optional.id, ''))).toBeNull()
    const required = await addField({ label: 'Must fill', kind: 'number', required: true })
    expect(await refusedWith(await save(required.id, null))).toBe('This one is required, so it cannot be left empty.')
    expect(await refusedWith(await save(required.id, ''))).toBe('This one is required, so it cannot be left empty.')
  })

  it('for a field that does not exist is a 404', async () => {
    const response = await save('no-such-field', 1)
    expect(response.status).toBe(404)
  })
})
