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

export interface ApiError {
  error: {
    code: string
    message: string
    /** One message per field of the request body, keyed by its dotted path. */
    fields?: Record<string, string>
  }
}
