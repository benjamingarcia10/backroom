import type { Locator, Page } from '@playwright/test'
import { weekIdOf } from '../../src/shared/schedule.ts'
import { addDays, daysBetween, weekStartOf } from '../../src/shared/time.ts'
import { sql } from './database.ts'
import { expect, shellReady } from './test.ts'

export const MAIN_STREET = 'loc-demo-main-street'
/** A Monday far from the demo's own weeks and from any daylight saving change. The demo week starts on Monday. */
export const WEEK = '2032-05-03'
export const dayOf = (index: number, week = WEEK) => addDays(week, index)

export const PEOPLE = {
  rowan: { id: 'per-demo-owner', name: 'Rowan Vale' },
  imani: { id: 'per-demo-manager', name: 'Imani Brook' },
  teo: { id: 'per-demo-staff-1', name: 'Teo Marsh' },
  priya: { id: 'per-demo-staff-2', name: 'Priya Lark' },
  jonah: { id: 'per-demo-staff-3', name: 'Jonah Reed' },
} as const
export type PersonKey = keyof typeof PEOPLE

export interface SeedShift {
  id: string
  person: PersonKey
  date: string
  starts: number
  ends: number
}

/** Puts shifts straight into the database, for what a test needs to exist before it starts. */
export async function seedWeek(weekStart: string, state: 'draft' | 'published', shifts: SeedShift[], locationId = MAIN_STREET) {
  const weekId = weekIdOf(locationId, weekStart)
  const published = state === 'published' ? "'2032-01-01T00:00:00.000Z'" : 'NULL'
  await sql(
    `INSERT INTO schedule_week (id, location_id, week_start, state, published_at) VALUES ('${weekId}', '${locationId}', '${weekStart}', '${state}', ${published})`,
  )
  for (const row of shifts) {
    await sql(
      `INSERT INTO shift (id, week_id, person_id, date, starts, ends) VALUES ('${row.id}', '${weekId}', '${PEOPLE[row.person].id}', '${row.date}', ${row.starts}, ${row.ends})`,
    )
  }
}

/** Opens the team view of one week and waits until its shifts are on screen. */
export async function openWeek(page: Page, weekStart = WEEK, day?: string) {
  await page.goto(`/schedule?view=team&week=${weekStart}${day ? `&day=${day}` : ''}`)
  await shellReady(page)
  await expect(page.getByTestId('week-grid').or(page.getByRole('navigation', { name: 'Days of the week' }))).toBeVisible()
}

export function gridCell(page: Page, person: PersonKey, date: string): Locator {
  return page.locator(`td[data-person="${PEOPLE[person].id}"][data-date="${date}"]`)
}

/** Opens the editor for a new shift: an empty cell on a laptop, the day's Add button on a phone. */
export async function startShift(page: Page, isMobile: boolean, person: PersonKey, date: string): Promise<Locator> {
  if (isMobile) {
    await page.getByRole('navigation', { name: 'Days of the week' }).getByRole('button').nth(daysBetween(weekStartOf(date, 1), date)).click()
    await page.getByRole('button', { name: 'Add shift', exact: true }).click()
  } else {
    await gridCell(page, person, date).getByRole('button', { name: /^Add a shift for/ }).click()
  }
  const editor = page.getByRole('dialog', { name: 'Add a shift' })
  // By id, because the option's text also says when the person is away that day.
  if (isMobile) await editor.getByLabel('Person').selectOption(PEOPLE[person].id)
  await expect(editor.getByLabel('Person')).toHaveValue(PEOPLE[person].id)
  return editor
}

/** A shift on screen, found by what a screen reader would call it. It works in the grid and in the day list. */
export function shift(page: Page, name: RegExp | string): Locator {
  return page.getByRole('button', { name })
}

export function total(page: Page, key: string): Locator {
  return page.getByTestId(`total-${key}`)
}

export interface SeedTimeOff {
  id: string
  person: PersonKey
  firstDay: string
  lastDay: string
  state: 'requested' | 'approved' | 'declined' | 'cancelled'
  note?: string
}

/** Puts a time-off request straight into the database, in the state a test needs it in. */
export async function seedTimeOff({ id, person, firstDay, lastDay, state, note }: SeedTimeOff) {
  const decided = state === 'approved' || state === 'declined' ? `'${PEOPLE.imani.id}', '2032-01-01T00:00:00.000Z'` : 'NULL, NULL'
  await sql(
    `INSERT INTO time_off (id, person_id, first_day, last_day, note, state, decided_by, decided_at) VALUES ('${id}', '${PEOPLE[person].id}', '${firstDay}', '${lastDay}', ${note ? `'${note}'` : 'NULL'}, '${state}', ${decided})`,
  )
}

/** Opens the Time off page on one of its views and waits for the shell. */
export async function openTimeOff(page: Page, view: 'approvals' | 'mine' | 'availability') {
  await page.goto(`/time-off?view=${view}`)
  await shellReady(page)
}
