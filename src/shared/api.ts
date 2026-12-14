import type { PayPeriod, PersonState, Role, WeekState } from './domain.ts'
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

export interface ApiError {
  error: {
    code: string
    message: string
    /** One message per field of the request body, keyed by its dotted path. */
    fields?: Record<string, string>
  }
}

/** Who ticked an item or completed a task, and when. */
export interface DoneMark {
  personId: string | null
  /** Null when the person's record no longer exists. */
  name: string | null
  /** A UTC timestamp. */
  at: string
}

export interface ChecklistRunItemView {
  id: string
  label: string
  /** Null until someone ticks it. */
  done: DoneMark | null
}

/** One day's checklist at one location. Its items were copied from the template when the day began. */
export interface ChecklistRunView {
  id: string
  name: string
  locationId: string
  date: IsoDate
  items: ChecklistRunItemView[]
}

export interface TaskShift {
  id: string
  personId: string
  personName: string
  starts: Minutes
  ends: Minutes
}

export interface TaskView {
  id: string
  title: string
  locationId: string
  date: IsoDate
  /** Null for a task for the whole day. */
  shift: TaskShift | null
  /** True when the task was made by a repeating task. */
  recurring: boolean
  done: DoneMark | null
}

export interface DayShift {
  id: string
  personId: string
  personName: string
  starts: Minutes
  ends: Minutes
}

export interface DayLocation {
  id: string
  name: string
  /** True when the viewer may tick items and complete tasks here on this day. */
  canWork: boolean
  runs: ChecklistRunView[]
  tasks: TaskView[]
  /** The day's published shifts here, in order of start. */
  shifts: DayShift[]
}

/** One day's checklists and tasks at every active location. */
export interface DayResponse {
  date: IsoDate
  /** The business's today, which may differ from the browser's. */
  today: IsoDate
  /** True when the viewer has a published shift on this day at any location. */
  onShift: boolean
  locations: DayLocation[]
}

export interface ChecklistItemTicked {
  item: ChecklistRunItemView
}

export interface TaskSaved {
  task: TaskView
}

export interface ChecklistTemplateView {
  id: string
  locationId: string
  name: string
  /** 0 is Sunday. */
  weekdays: number[]
  items: Array<{ id: string; label: string }>
}

export interface ChecklistTemplatesResponse {
  templates: ChecklistTemplateView[]
}

export interface RecurringTaskView {
  id: string
  locationId: string
  title: string
  weekdays: number[]
}

export interface RecurringTasksResponse {
  recurring: RecurringTaskView[]
}
