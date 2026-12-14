import type { PayPeriod, PersonState, Role, WeekState } from './domain.ts'
import type { ModuleId } from './modules.ts'
import type { DateRange, IsoDate, Minutes } from './time.ts'

export interface HealthResponse {
  ok: true
  migrations: number
}

export interface BusinessSummary {
  name: string
  timeZone: string
  weekStart: number
  payPeriod: PayPeriod
  payPeriodAnchor: IsoDate | null
  modules: ModuleId[]
}

export interface Viewer {
  personId: string
  email: string
  displayName: string
  role: Role
}

export interface BootstrapResponse {
  /** False until the owner has finished the setup wizard. */
  setup: boolean
  /** The one thing a signed-out visitor may see, for the sign-in page. Null before setup. */
  businessName: string | null
  /** Null when nobody is signed in. */
  viewer: Viewer | null
  /** Null when nobody is signed in or setup has not run. */
  business: BusinessSummary | null
}

export interface OpeningHours {
  weekday: number
  opens: Minutes
  closes: Minutes
}

export interface LocationSummary {
  id: string
  name: string
  address: string | null
  hours: OpeningHours[]
  archived: boolean
}

export interface ShiftTemplateSummary {
  id: string
  name: string
  /** Null when the template is offered at every location. */
  locationId: string | null
  starts: Minutes
  ends: Minutes
}

export interface SpecialDaySummary {
  id: string
  date: IsoDate
  label: string
  /** Null when the day applies to every location. */
  locationId: string | null
  /** Both null on a closed day. */
  opens: Minutes | null
  closes: Minutes | null
}

/** Where and when the business works. Every signed-in person can read it. */
export interface WorkplaceResponse {
  locations: LocationSummary[]
  shiftTemplates: ShiftTemplateSummary[]
  /** Today and later, in date order. */
  specialDays: SpecialDaySummary[]
}

/** Everything the owner can change, including archived locations and past special days. */
export interface SettingsResponse extends WorkplaceResponse {
  business: BusinessSummary
}

export interface PersonSummary {
  id: string
  email: string
  displayName: string
  role: Role
  state: Exclude<PersonState, 'removed'>
}

export interface PeopleResponse {
  people: PersonSummary[]
}

export interface ShiftSummary {
  id: string
  personId: string
  /** The day the shift starts on. */
  date: IsoDate
  starts: Minutes
  /** At or below `starts` when the shift ends the next day. */
  ends: Minutes
  note: string | null
  /** Send it back with an edit. A save that names an old version is refused. */
  version: number
}

export interface SchedulePerson {
  id: string
  displayName: string
}

/** A special day as it applies to the week's location. */
export interface ScheduleSpecialDay {
  date: IsoDate
  label: string
  /** Both null on a closed day, which takes no shifts. */
  opens: Minutes | null
  closes: Minutes | null
}

/** One location's week. Staff get the shifts of a published week only. */
export interface ScheduleWeekResponse {
  locationId: string
  weekStart: IsoDate
  /** A week nobody has touched is a draft. */
  state: WeekState
  publishedAt: string | null
  /** Everyone who can be scheduled, and anyone else who has a shift in this week, by name. */
  people: SchedulePerson[]
  /** In order of date, start and person name. */
  shifts: ShiftSummary[]
  specialDays: ScheduleSpecialDay[]
}

export interface MyShift extends ShiftSummary {
  locationId: string
}

/** The signed-in person's published shifts from a date on, in date order. */
export interface MyShiftsResponse {
  from: IsoDate
  shifts: MyShift[]
}

export interface ShiftSaved {
  shift: ShiftSummary
}

export interface WeekPublished {
  state: WeekState
  publishedAt: string | null
}

export interface WeekCopied {
  copied: number
  /** Shifts left out: the day is a closure, the person has left, or they already work then. */
  skipped: number
}

export interface AnnouncementSummary {
  id: string
  title: string
  /** Markdown. Render it with `renderMarkdown` from `src/app/lib/markdown.ts`. */
  body: string
  pinned: boolean
  /** The last date staff see the post, or null when it stays until deleted. */
  expiresOn: IsoDate | null
  /** An instant, as an ISO string. */
  postedAt: string
  /** The author's name, or null once they have left the team. */
  author: string | null
  /** Whether the signed-in person has acknowledged it. */
  read: boolean
  /** How many active people have read it, out of how many. Null for staff. */
  readers: { read: number; of: number } | null
}

export interface AnnouncementsResponse {
  /** Pinned first, then newest first. */
  current: AnnouncementSummary[]
  /** Posts past their last date, newest first. Always empty for staff. */
  past: AnnouncementSummary[]
}

export interface UnreadAnnouncement {
  id: string
  title: string
  pinned: boolean
  postedAt: string
}

/** What the navigation badge and the Today page show. */
export interface UnreadAnnouncementsResponse {
  count: number
  /** The first few, pinned first. */
  posts: UnreadAnnouncement[]
}

export interface ReadersResponse {
  read: Array<{ personId: string; displayName: string; at: string }>
  unread: Array<{ personId: string; displayName: string }>
}

export interface HandbookEntry {
  id: string
  title: string
  updatedAt: string
  /** A short stretch of the page around the search term. Null outside a search, or when only the title matched. */
  snippet: string | null
}

export interface HandbookContentsResponse {
  /** In handbook order, or for a search, title matches first. */
  pages: HandbookEntry[]
}

export interface HandbookPageResponse {
  id: string
  title: string
  /** Markdown. */
  body: string
  updatedAt: string
  /** Counts saves. Send it back with a save, so a save over someone else's newer one is refused. */
  revision: number
  updatedBy: string | null
}

export interface HoursShift extends MyShift {
  /** What `shiftMinutes` says the shift is worth. */
  minutes: number
}

export interface PersonHours {
  personId: string
  displayName: string
  /** The sum of `minutes` over `shifts`. */
  minutes: number
  /** In date order. */
  shifts: HoursShift[]
}

/** A draft week inside the period that has shifts. None of them count until the week is published. */
export interface DraftWeek {
  locationId: string
  weekStart: IsoDate
  shifts: number
}

/**
 * Hours from published shifts in one pay period. A shift counts in the
 * period of the day it starts on. Staff get their own row only.
 */
export interface HoursReport {
  period: DateRange
  /** Null for every location. */
  locationId: string | null
  /** By name. Only people with a published shift in the period. */
  people: PersonHours[]
  minutes: number
  /** Always empty for staff, who never see a draft. */
  draftWeeks: DraftWeek[]
}

export interface ApiError {
  error: {
    code: string
    message: string
    /** One message per field of the request body, keyed by its dotted path. */
    fields?: Record<string, string>
  }
}
