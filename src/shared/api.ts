import type { PayPeriod, PersonState, Role } from './domain.ts'
import type { ModuleId } from './modules.ts'
import type { IsoDate, Minutes } from './time.ts'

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

export interface ApiError {
  error: {
    code: string
    message: string
    /** One message per field of the request body, keyed by its dotted path. */
    fields?: Record<string, string>
  }
}
