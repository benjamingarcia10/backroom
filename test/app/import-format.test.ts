import { describe, expect, it } from 'vitest'
import {
  autoMapping,
  morningRule,
  parseCsv,
  readDate,
  readRow,
  readTimes,
  type ImportMapping,
  type ImportOptions,
} from '../../src/shared/importFormat.ts'

const OPTIONS: ImportOptions = { year: null, dayFirst: false, morningFrom: 7, locationId: null }
const at = (hour: number, minute = 0) => hour * 60 + minute

describe('readTimes reads one start-end cell or two cells', () => {
  const cases: Array<[label: string, start: string, end: string | null, expected: [number, number] | null, morningFrom?: number]> = [
    ['a bare range is afternoon by default', '2-7', null, [at(14), at(19)]],
    ['am and pm on both sides', '2pm-7pm', null, [at(14), at(19)]],
    ['24-hour clock in two cells', '14:00', '19:00', [at(14), at(19)]],
    ['a 12-hour time with a space before PM', '2:30 PM', '9:00 PM', [at(14, 30), at(21)]],
    ['minutes on both sides, no marker', '10:15-3:30', null, [at(10, 15), at(15, 30)]],
    ['a morning start reads the end after it', '9-5', null, [at(9), at(17)]],
    ['noon start', '12-8', null, [at(12), at(20)]],
    ['an end before the start is the next day', '10pm-2am', null, [at(22), at(2)]],
    ['a marker on the end anchors the start', '10-2pm', null, [at(10), at(14)]],
    ['a marker on the start anchors the end', '6pm-1', null, [at(18), at(1)]],
    ['an en dash and spaces', '9:30 – 4', null, [at(9, 30), at(16)]],
    ['the word to', '8 to 4', null, [at(8), at(16)]],
    ['dotted markers', '9 a.m.-5 p.m.', null, [at(9), at(17)]],
    ['a leading zero is the 24-hour clock', '07:00-15:00', null, [at(7), at(15)]],
    ['four digits are the 24-hour clock', '0900-1730', null, [at(9), at(17, 30)]],
    ['six is the afternoon when mornings start at seven', '6-10', null, [at(18), at(22)]],
    ['six is the morning when mornings start at six', '6-10', null, [at(6), at(10)], 6],
    ['separate cells with bare hours', '2', '7', [at(14), at(19)]],
    ['words are not times', 'open-close', null, null],
    ['an hour past 23', '25:00', '26:00', null],
    ['minutes past 59', '2:75-5', null, null],
    ['a zero hour with a marker', '0pm-5pm', null, null],
    ['a bare end equal to the start is twelve hours later', '9-9', null, [at(9), at(21)]],
    ['the same start and end on the 24-hour clock', '14:00-14:00', null, null],
    ['an empty cell', '', null, null],
    ['an end missing from two cells', '9', '', null],
    ['three parts', '9-5-6', null, null],
  ]
  it.each(cases)('%s: %s %s', (_label, start, end, expected, morningFrom = 7) => {
    const read = readTimes(start, end, morningFrom)
    expect(read.ok ? [read.starts, read.ends] : null).toEqual(expected)
  })
})

describe('readDate reads common spellings and never guesses', () => {
  const cases: Array<[text: string, options: Partial<ImportOptions>, expected: string | null]> = [
    ['2026-03-05', {}, '2026-03-05'],
    ['2026/3/5', {}, '2026-03-05'],
    ['3/5/2026', {}, '2026-03-05'],
    ['3/5/26', {}, '2026-03-05'],
    ['5/3/2026', { dayFirst: true }, '2026-03-05'],
    ['3/5', { year: 2025 }, '2025-03-05'],
    ['3/5', {}, null],
    ['Mar 5, 2026', {}, '2026-03-05'],
    ['5 March 2026', {}, '2026-03-05'],
    ['Thursday, March 5', { year: 2026 }, '2026-03-05'],
    ['Thu 3/5/2026', {}, '2026-03-05'],
    ['2/30/2026', {}, null],
    ['13/5/2026', {}, null],
    ['next tuesday', {}, null],
    ['', {}, null],
  ]
  it.each(cases)('%s %o', (text, options, expected) => {
    const read = readDate(text, { ...OPTIONS, ...options })
    expect(read.ok ? read.date : null).toBe(expected)
  })

  it('says to choose a year when the file has none', () => {
    const read = readDate('3/5', OPTIONS)
    expect(read.ok).toBe(false)
    if (!read.ok) expect(read.problem).toMatch(/year/i)
  })
})

describe('parseCsv', () => {
  it('reads quotes, doubled quotes, line breaks inside a cell, CRLF and a byte order mark', () => {
    const text = '﻿date,person,note\r\n2026-01-02,"Doe, Sam","Said ""hi""\nthen left"\r\n\r\n2026-01-03,Ana,\n'
    expect(parseCsv(text)).toEqual([
      ['date', 'person', 'note'],
      ['2026-01-02', 'Doe, Sam', 'Said "hi"\nthen left'],
      [''],
      ['2026-01-03', 'Ana', ''],
    ])
  })

  it('reads a file separated by semicolons or tabs', () => {
    expect(parseCsv('date;person\n2026-01-02;Ana')).toEqual([
      ['date', 'person'],
      ['2026-01-02', 'Ana'],
    ])
    expect(parseCsv('date\tperson\n2026-01-02\tAna')).toEqual([
      ['date', 'person'],
      ['2026-01-02', 'Ana'],
    ])
  })

  it('keeps a cell that starts with a formula character as text', () => {
    expect(parseCsv('note\n=HYPERLINK("x")')[1]).toEqual(['=HYPERLINK("x")'])
  })
})

describe('autoMapping', () => {
  it('maps headers that match the standard names, in any case', () => {
    expect(autoMapping(['Date', ' PERSON ', 'start', 'End', 'Location', 'note', 'other'])).toEqual({
      date: 0,
      person: 1,
      start: 2,
      end: 3,
      times: null,
      location: 4,
      note: 5,
    })
  })

  it('leaves unknown headers for the owner to map', () => {
    expect(autoMapping(['Day', 'Who', 'Shift'])).toEqual({ date: null, person: null, start: null, end: null, times: null, location: null, note: null })
  })
})

describe('readRow applies the mapping', () => {
  const mapping: ImportMapping = { date: 0, person: 1, start: null, end: null, times: 2, location: null, note: 3 }

  it('reads a row through a single times column', () => {
    expect(readRow(['3/5/2026', ' Sam  Doe ', '2-7', 'Covering'], mapping, OPTIONS)).toEqual({
      ok: true,
      row: { date: '2026-03-05', person: 'Sam Doe', starts: at(14), ends: at(19), location: null, note: 'Covering' },
    })
  })

  it('lists every unreadable field', () => {
    const read = readRow(['someday', '', 'open-close', ''], mapping, OPTIONS)
    expect(read.ok).toBe(false)
    if (!read.ok) expect(read.problems).toHaveLength(3)
  })
})

describe('morningRule', () => {
  it('says how a time with no am or pm is read', () => {
    expect(morningRule(7)).toBe(
      'When a time has no am or pm, a start of 7 to 11 is the morning, 12 is noon and 1 to 6 is the afternoon. The end is the first time after the start.',
    )
    expect(morningRule(12)).toBe('When a time has no am or pm, a start of 12 is noon and 1 to 11 is the afternoon. The end is the first time after the start.')
  })
})
