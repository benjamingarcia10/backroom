import { asc, eq, gte, isNull } from 'drizzle-orm'
import type { LocationSummary, WorkplaceResponse } from '../shared/api.ts'
import type { LocationInput } from '../shared/schemas.ts'
import type { IsoDate } from '../shared/time.ts'
import { weekdaysOf } from '../shared/tasks.ts'
import type { Database } from './db/client.ts'
import { location, locationHours, shiftTemplate, specialDay } from './db/schema.ts'

export interface WorkplaceQuery {
  /** Archived locations are kept for old schedules and hidden from everyday screens. */
  includeArchived?: boolean
  /** Leaves out special days before this date. */
  specialDaysFrom?: IsoDate
  /** Only this location, for a shared device that belongs to it. */
  onlyAt?: string
}

export async function loadWorkplace(db: Database, query: WorkplaceQuery = {}): Promise<WorkplaceResponse> {
  const [locations, hours, templates, days] = await db.batch([
    db
      .select()
      .from(location)
      .where(query.includeArchived ? undefined : isNull(location.archivedAt))
      .orderBy(asc(location.position), asc(location.createdAt)),
    db.select().from(locationHours).orderBy(asc(locationHours.weekday)),
    db.select().from(shiftTemplate).orderBy(asc(shiftTemplate.position), asc(shiftTemplate.starts)),
    db
      .select()
      .from(specialDay)
      .where(query.specialDaysFrom ? gte(specialDay.date, query.specialDaysFrom) : undefined)
      .orderBy(asc(specialDay.date)),
  ])

  const shown = query.onlyAt ? locations.filter((row) => row.id === query.onlyAt) : locations
  const listed = new Set(shown.map((row) => row.id))
  const summaries: LocationSummary[] = shown.map((row) => ({
    id: row.id,
    name: row.name,
    address: row.address,
    archived: row.archivedAt !== null,
    hours: hours
      .filter((day) => day.locationId === row.id)
      .map((day) => ({ weekday: day.weekday, opens: day.opens, closes: day.closes })),
  }))
  const offered = (locationId: string | null) => locationId === null || listed.has(locationId)

  return {
    locations: summaries,
    shiftTemplates: templates
      .filter((row) => offered(row.locationId))
      .map((row) => ({
        id: row.id,
        name: row.name,
        locationId: row.locationId,
        starts: row.starts,
        ends: row.ends,
        weekdays: weekdaysOf(row.weekdays),
      })),
    specialDays: days
      .filter((row) => offered(row.locationId))
      .map((row) => ({
        id: row.id,
        date: row.date,
        label: row.label,
        locationId: row.locationId,
        opens: row.opens,
        closes: row.closes,
      })),
  }
}

/** The statements that store one location's name, address and opening hours. Run them in one batch. */
export function locationStatements(db: Database, id: string, input: LocationInput, position?: number) {
  const fields = { name: input.name, address: input.address }
  return [
    db
      .insert(location)
      .values({ id, ...fields, position: position ?? 0 })
      .onConflictDoUpdate({ target: location.id, set: fields }),
    db.delete(locationHours).where(eq(locationHours.locationId, id)),
    ...input.hours.map((day) => db.insert(locationHours).values({ locationId: id, ...day })),
  ] as const
}
