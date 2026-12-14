import type { Locator, Page } from '@playwright/test'
import { PEOPLE, WEEK, type PersonKey } from './schedule.ts'
import { expect, shellReady } from './test.ts'

/**
 * The demo pays every two weeks from 2026-01-05, so the schedule tests' WEEK
 * starts a pay period, which ends on the Sunday a week later.
 */
export const PERIOD = { start: WEEK, end: '2032-05-16' }
export const NEXT_PERIOD = { start: '2032-05-17', end: '2032-05-30' }

/** Opens the hours page at the pay period that starts on `start`, and waits for its numbers. */
export async function openHours(page: Page, start = PERIOD.start, location?: string) {
  await page.goto(`/hours?period=${start}${location ? `&location=${location}` : ''}`)
  await shellReady(page)
  await expect(page.getByTestId('hours-loading')).toHaveCount(0)
}

export function personTotal(page: Page, person: PersonKey): Locator {
  return page.getByTestId(`hours-total-${PEOPLE[person].id}`)
}

/** Opens one person's shifts: a table row's button on a laptop, a card on a phone. */
export async function showShifts(page: Page, person: PersonKey) {
  await page.locator('summary, button[aria-expanded]').filter({ hasText: PEOPLE[person].name }).click()
}

/** The `h` and `min` text the page writes, back into minutes. */
export function minutesIn(text: string): number {
  const hours = /(\d+) h/.exec(text)?.[1] ?? '0'
  const minutes = /(\d+) min/.exec(text)?.[1] ?? '0'
  return Number(hours) * 60 + Number(minutes)
}
