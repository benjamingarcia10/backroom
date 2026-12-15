import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { convertSheet } from '../../scripts/examples/sheet-to-csv.ts'
import { repoRoot, runNode } from '../../scripts/lib/run.ts'

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'block-schedule.csv')

describe('the example block-sheet converter', () => {
  it('writes one standard row per shift, rolls the year over, and keeps an out-of-order month in its year', async () => {
    const result = convertSheet(await readFile(FIXTURE, 'utf8'))
    expect(result.csv.trim().split('\n')).toEqual([
      'date,person,start,end,location,note',
      '2025-11-28,Avery Lin,10:15,3:30,,',
      '2025-11-28,Blake Ortiz,3,8,,',
      '2025-11-29,Casey Moss,9,5,,',
      '2025-12-31,Avery Lin,8,12,,',
      '2025-12-31,Casey Moss,11,7,,',
      '2026-01-02,Blake Ortiz,10,6,,',
      '2025-10-31,Casey Moss,4,10,,',
    ])
    expect(result.sections.map((section) => `${section.month} ${section.year}`)).toEqual(['november 2025', 'december 2025', 'january 2026', 'october 2025'])
  })

  it('reports a row it cannot read with its row number, and an hours column that disagrees', async () => {
    const result = convertSheet(await readFile(FIXTURE, 'utf8'))
    expect(result.problems).toEqual([{ row: 9, message: '“12-close” for Blake Ortiz is not a time range it can read.' }])
    expect(result.warnings).toEqual([{ row: 13, message: 'Casey Moss: the sheet says 7.5 hours, the times say 8.' }])
  })

  it('runs from the command line and writes the file it is given', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'backroom-convert-'))
    try {
      const out = path.join(folder, 'import.csv')
      const run = await runNode(path.join(repoRoot, 'scripts', 'examples', 'sheet-to-csv.ts'), [FIXTURE, '--out', out, '--location', 'Main Street'])
      expect(run.code, run.output).toBe(0)
      expect(run.output).toContain('7 shifts written')
      expect(run.output).toContain('Row 9: not converted.')
      expect((await readFile(out, 'utf8')).split('\n')[1]).toBe('2025-11-28,Avery Lin,10:15,3:30,Main Street,')
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  it('is never imported by the app', async () => {
    const files = (await readdir(path.join(repoRoot, 'src'), { recursive: true })).filter((file) => /\.tsx?$/.test(file))
    for (const file of files) {
      expect(await readFile(path.join(repoRoot, 'src', file), 'utf8'), file).not.toMatch(/examples\/sheet-to-csv|sheet-to-csv/)
    }
  })
})
