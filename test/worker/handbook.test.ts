import { beforeAll, describe, expect, it } from 'vitest'
import type { HandbookContentsResponse, HandbookPageResponse } from '../../src/shared/api.ts'
import { auditActions, call, cookieFor, errorCode, migrate, seedBusiness } from './support.ts'

let manager: string | undefined
let staff: string | undefined

async function create(title: string, body = '', cookie = manager): Promise<string> {
  const response = await call('/api/handbook', { method: 'POST', cookie, body: { title, body } })
  expect(response.status, await response.clone().text()).toBe(201)
  return ((await response.json()) as { id: string }).id
}

async function contents(query = '', cookie = staff): Promise<HandbookContentsResponse['pages']> {
  const response = await call(`/api/handbook${query ? `?q=${encodeURIComponent(query)}` : ''}`, { cookie })
  expect(response.status).toBe(200)
  return ((await response.json()) as HandbookContentsResponse).pages
}

async function page(id: string, cookie = staff): Promise<HandbookPageResponse> {
  const response = await call(`/api/handbook/${id}`, { cookie })
  expect(response.status).toBe(200)
  return response.json()
}

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  manager = await cookieFor('manager')
  staff = await cookieFor('staff')
})

describe('pages', () => {
  it('are added at the end of the contents and read by everyone', async () => {
    const first = await create('Opening routine', '## Doors\n\nUnlock at nine.')
    const second = await create('Closing routine')
    const ids = (await contents()).map((entry) => entry.id)
    expect(ids.indexOf(first)).toBeLessThan(ids.indexOf(second))
    expect(await page(first)).toMatchObject({ title: 'Opening routine', body: '## Doors\n\nUnlock at nine.', updatedBy: 'manager' })
    expect(await auditActions()).toContain('handbook.page_created')
  })

  it('are edited by managers, and staff see the new text on their next read', async () => {
    const id = await create('Returns policy', 'Old text')
    const before = await page(id)
    const saved = await call(`/api/handbook/${id}`, {
      method: 'PUT',
      cookie: manager,
      body: { title: 'Returns policy', body: 'New text', expectedRevision: before.revision },
    })
    expect(saved.status).toBe(200)
    expect((await page(id)).body).toBe('New text')
    expect(await auditActions()).toContain('handbook.page_updated')
  })

  it('refuse a save made over someone else’s newer save', async () => {
    const id = await create('Shared page', 'First')
    const opened = await page(id)
    const edit = (body: string) =>
      call(`/api/handbook/${id}`, { method: 'PUT', cookie: manager, body: { title: 'Shared page', body, expectedRevision: opened.revision } })
    expect((await edit('Second')).status).toBe(200)
    const late = await edit('Third')
    expect(late.status).toBe(409)
    expect(await errorCode(late)).toBe('edited_elsewhere')
    expect((await page(id)).body).toBe('Second')
  })

  it('can be deleted by a manager', async () => {
    const id = await create('Temporary')
    expect((await call(`/api/handbook/${id}`, { method: 'DELETE', cookie: manager })).status).toBe(200)
    expect((await call(`/api/handbook/${id}`, { cookie: staff })).status).toBe(404)
  })

  it('cannot be created, changed, reordered or deleted by staff', async () => {
    const id = await create('Locked')
    expect((await call('/api/handbook', { method: 'POST', cookie: staff, body: { title: 'Mine', body: '' } })).status).toBe(403)
    expect((await call(`/api/handbook/${id}`, { method: 'PUT', cookie: staff, body: { title: 'Mine', body: '' } })).status).toBe(403)
    expect((await call('/api/handbook/order', { method: 'PUT', cookie: staff, body: { ids: [] } })).status).toBe(403)
    expect((await call(`/api/handbook/${id}`, { method: 'DELETE', cookie: staff })).status).toBe(403)
  })
})

describe('order', () => {
  it('is saved as given and kept', async () => {
    const ids = (await contents()).map((entry) => entry.id)
    const reversed = ids.toReversed()
    expect((await call('/api/handbook/order', { method: 'PUT', cookie: manager, body: { ids: reversed } })).status).toBe(200)
    expect((await contents()).map((entry) => entry.id)).toEqual(reversed)
    expect(await auditActions()).toContain('handbook.reordered')
  })

  it('must name every page exactly once', async () => {
    const ids = (await contents()).map((entry) => entry.id)
    for (const wrong of [ids.slice(1), [...ids, ids[0]], [...ids.slice(1), 'stranger']]) {
      const response = await call('/api/handbook/order', { method: 'PUT', cookie: manager, body: { ids: wrong } })
      expect(response.status).toBe(409)
      expect(await errorCode(response)).toBe('stale_order')
    }
  })
})

describe('search', () => {
  it('finds a word that is only in a body, and puts title matches first', async () => {
    const body = await create('Fitting rooms', 'Count the hangers and check every cubicle for forgotten items.')
    const titled = await create('Hangers and rails')
    const results = await contents('hangers')
    expect(results.map((entry) => entry.id).slice(0, 2)).toEqual([titled, body])
    expect(results[1]?.snippet).toMatch(/hangers/i)
  })

  it('matches only the word, with % and _ taken literally', async () => {
    await create('Discounts', 'Staff get 20% off.')
    expect((await contents('20%')).map((entry) => entry.title)).toEqual(['Discounts'])
    expect(await contents('zzz_nothing')).toEqual([])
    expect(await contents('%')).toHaveLength(1)
  })
})
