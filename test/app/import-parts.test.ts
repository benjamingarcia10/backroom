import { describe, expect, it } from 'vitest'
import type { ImportRowResult } from '../../src/shared/api.ts'
import { combineParts } from '../../src/shared/importParts.ts'

const create = (line: number, date: string, personId: string, starts: number, ends: number): ImportRowResult => ({
  line,
  status: 'create',
  date,
  personId,
  locationId: 'loc-main',
  starts,
  ends,
  week: 'published',
  lands: 'history',
  conflicts: [],
  toCalendar: false,
})

describe('combining the parts of a checked file', () => {
  it('counts a shift the file repeats in another part once, as the import will', () => {
    const rows = [create(2, '2026-03-02', 'per-ana', 540, 1020), create(3, '2026-03-03', 'per-ana', 540, 1020), create(900, '2026-03-02', 'per-ana', 540, 1020)]
    const combined = combineParts(rows)
    expect(combined.filter((row) => row.status === 'create').map((row) => row.line)).toEqual([2, 3])
    expect(combined.find((row) => row.line === 900)).toEqual({ line: 900, status: 'exists', repeatOf: 2 })
    expect(combined.find((row) => row.line === 2)).toMatchObject({ status: 'create', conflicts: [] })
  })

  it('still flags two different shifts in different parts that overlap', () => {
    const combined = combineParts([create(2, '2026-03-02', 'per-ana', 540, 1020), create(900, '2026-03-02', 'per-ana', 600, 900)])
    expect(combined.map((row) => row.status === 'create' && row.conflicts)).toEqual([['double_booking'], ['double_booking']])
  })
})
