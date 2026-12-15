import type { ImportRowResult } from './api.ts'
import { findConflicts, type ConflictKind } from './conflicts.ts'

/**
 * Joins the answers for each part of a checked file into what the import
 * will do. The Worker sees one part at a time, so a shift the file repeats
 * in a later part comes back as one to add twice. The import adds it once
 * (the later part finds it stored), so the later row is counted as there
 * already, and only then are the parts checked against each other for
 * double bookings.
 */
export function combineParts(rows: readonly ImportRowResult[]): ImportRowResult[] {
  const firstLine = new Map<string, number>()
  const deduped = rows.map((row): ImportRowResult => {
    if (row.status !== 'create') return row
    const key = `${row.personId}|${row.date}|${row.starts}`
    const repeatOf = firstLine.get(key)
    if (repeatOf !== undefined) return { line: row.line, status: 'exists', repeatOf }
    firstLine.set(key, row.line)
    return row
  })
  const creating = deduped.flatMap((row) => (row.status === 'create' ? [{ ...row, id: String(row.line) }] : []))
  const found = new Map<string, Set<ConflictKind>>()
  for (const conflict of findConflicts(creating, { shifts: creating, rules: [], timeOff: [] })) {
    found.set(conflict.shiftId, (found.get(conflict.shiftId) ?? new Set()).add(conflict.kind))
  }
  return deduped.map((row) =>
    row.status === 'create' && found.has(String(row.line)) ? { ...row, conflicts: [...new Set([...row.conflicts, ...(found.get(String(row.line)) ?? [])])] } : row,
  )
}
