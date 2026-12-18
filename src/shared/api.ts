import type { ApprovedTimeOff, AvailabilityRule, Conflict } from './conflicts.ts'
import type { AvailabilityKind, PayPeriod, PersonState, Role, TimeOffState, TradeAction, TradeState, WeekState } from './domain.ts'
import type { LogFieldKind, LogValue } from './log.ts'
import type { ModuleId } from './modules.ts'
import type { DateRange, IsoDate, Minutes, Weekday } from './time.ts'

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

/** Why a sign-in ended on the sign-in page. The page turns each into a sentence. */
export type SignInError = 'cancelled' | 'expired' | 'google' | 'not_owner' | 'not_invited' | 'other_account' | 'shared_device'

export interface BootstrapResponse {
  /** False until the owner has finished the setup wizard. */
  setup: boolean
  /** The one thing a signed-out visitor may see, for the sign-in page. Null before setup. */
  businessName: string | null
  /** Null when nobody is signed in. */
  viewer: Viewer | null
  /** Null when nobody is signed in or setup has not run. */
  business: BusinessSummary | null
  /** Set when this browser is a shared store device. `viewer` is then null. */
  device: DeviceSummary | null
  /** Changes whenever anything above that the navigation and the router read changes. `PulseResponse.version` is the same mark. */
  version: string
}

/** A count in the navigation: something waiting on the viewer. */
export type PulseCount = 'timeOff' | 'trades' | 'announcements' | 'calendar'

/**
 * What every open page asks for every 30 seconds: whether bootstrap has
 * changed, and the viewer's navigation counts. A count is left out while its
 * module is off or it does not apply to the viewer.
 */
export interface PulseResponse {
  /** The bootstrap version as it would be now. A page reloads bootstrap when it differs from the one it has. */
  version: string
  counts: Partial<Record<PulseCount, number>>
  /** Moves when anyone reads a post, so a manager's open feed refreshes its read counts. Null for anyone else. */
  reads: number | null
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
  /** The days it is offered on, 0 is Sunday. All seven when it is offered every day. */
  weekdays: Weekday[]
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
  /**
   * What a manager needs to see before placing a shift, and what is wrong
   * with the shifts already placed. All three are empty for staff.
   */
  timeOff: ApprovedTimeOff[]
  availability: AvailabilityRule[]
  /** Every conflict of every shift in `shifts`, counting shifts at other locations. */
  conflicts: Conflict[]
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
  /** Shifts left out: the day is a closure, or the person has left. */
  skipped: number
  /** Copied shifts that conflict with time off, availability or another shift. They are marked in the week. */
  flagged: number
}

export interface AvailabilityDay {
  weekday: number
  kind: AvailabilityKind
  /** Both null unless `kind` is `window`. */
  starts: Minutes | null
  ends: Minutes | null
}

export interface AvailabilityResponse {
  personId: string
  /** Only the weekdays that differ from "available all day". */
  days: AvailabilityDay[]
}

/** A shift that a time-off request overlaps. */
export interface AffectedShift {
  id: string
  date: IsoDate
  starts: Minutes
  ends: Minutes
  locationName: string
  /** False while the shift's week is a draft that staff cannot see yet. */
  published: boolean
}

export interface TimeOffSummary {
  id: string
  personId: string
  firstDay: IsoDate
  lastDay: IsoDate
  note: string | null
  state: TimeOffState
  /** Set once a manager has answered. */
  decidedByName: string | null
  decisionNote: string | null
  createdAt: string
}

export interface TeamTimeOff extends TimeOffSummary {
  personName: string
  /** False when the signed-in manager may not answer this one, such as their own request. */
  canDecide: boolean
  /** The person's shifts on the days asked for. */
  affectedShifts: AffectedShift[]
}

/** The signed-in person's own requests, newest first. */
export interface MyTimeOffResponse {
  today: IsoDate
  requests: TimeOffSummary[]
}

/** For managers: requests waiting for an answer, oldest first, then approved time off that has not ended. */
export interface TeamTimeOffResponse {
  pending: TeamTimeOff[]
  upcoming: TeamTimeOff[]
}

export interface TimeOffSaved {
  request: TimeOffSummary
  /** The person's shifts on those days, so the manager who approved knows what to move. */
  affectedShifts: AffectedShift[]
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
    /** Set with code `conflicts`: what stands in the way of the shift. Send the save again with `override: true` to keep it. */
    conflicts?: Conflict[]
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

export interface TradePerson {
  id: string
  displayName: string
}

/** The shift a trade is about, as it is now. */
export interface TradeShift {
  id: string
  date: IsoDate
  starts: Minutes
  ends: Minutes
  note: string | null
  locationId: string
  locationName: string
}

export interface TradeView {
  id: string
  state: TradeState
  shift: TradeShift
  /** The person giving the shift away. */
  from: TradePerson
  /** The coworker it was offered to, or null when it was offered to anyone. */
  to: TradePerson | null
  /** Who accepted it. */
  taker: TradePerson | null
  note: string | null
  decidedByName: string | null
  decisionNote: string | null
  updatedAt: string
  /** What the signed-in person may do to it now. */
  actions: TradeAction[]
  /**
   * What stands in the way of the person who would take the shift: the
   * signed-in person for an offer they could take, the taker for a manager
   * deciding. Empty otherwise.
   */
  conflicts: Conflict[]
}

export interface TradesResponse {
  today: IsoDate
  /** Offers the signed-in person can take, soonest shift first. An offer to anyone shows only to people free to work it. */
  available: TradeView[]
  /** Trades the signed-in person is part of: the open ones, then those closed in the last two weeks. */
  mine: TradeView[]
  /** For managers, accepted trades waiting for an answer, soonest shift first. Empty for staff. */
  waiting: TradeView[]
}

export interface TradeSaved {
  id: string
  state: TradeState
}

/** Coworkers free to work a shift, who can be offered it by name. */
export interface TradeCoworkersResponse {
  coworkers: TradePerson[]
}

export interface LogFieldView {
  id: string
  label: string
  kind: LogFieldKind
  required: boolean
  min: number | null
  max: number | null
  archived: boolean
}

export interface LogFieldsResponse {
  /** Every field, active ones first in their order, then archived ones. */
  fields: LogFieldView[]
}

export interface LogFieldSaved {
  field: LogFieldView
}

/** One person's value for one field on the day they worked at one location. */
export interface LogEntryView {
  fieldId: string
  personId: string
  locationId: string
  date: IsoDate
  value: LogValue
  updatedAt: string
  /** Who last changed it, when that was someone else, such as a manager correcting it. */
  updatedByName: string | null
}

export interface LogEntrySaved {
  /** Null once the entry is cleared. */
  entry: LogEntryView | null
}

/** A place where the person works that day, and whether they may write its log now by `mayWorkOn`. */
export interface LogPlace {
  locationId: string
  name: string
  canWrite: boolean
  shifts: Array<{ starts: Minutes; ends: Minutes }>
}

export interface LogTodayResponse {
  /** Yesterday while a shift dated yesterday is still open, as on the tasks card. */
  date: IsoDate
  today: IsoDate
  /** The active fields in order. */
  fields: LogFieldView[]
  places: LogPlace[]
  entries: LogEntryView[]
}

/** One person at one location on the day: their published shifts there, and what they logged. */
export interface LogDayRow {
  personId: string
  personName: string
  locationId: string
  locationName: string
  shifts: Array<{ id: string; starts: Minutes; ends: Minutes }>
  entries: LogEntryView[]
}

export interface LogDayResponse {
  date: IsoDate
  /** The active fields in order, then any archived field that has an entry this day. */
  fields: LogFieldView[]
  rows: LogDayRow[]
}

export interface LogTrendPoint {
  date: IsoDate
  /** The sum of every entry that day. */
  total: number
  entries: number
}

export interface LogTrendResponse {
  field: LogFieldView
  from: IsoDate
  to: IsoDate
  /** Only the days that have an entry, in date order. */
  points: LogTrendPoint[]
}

/** A shared store device, as the device itself sees it. */
export interface DeviceSummary {
  name: string
  locationId: string
  locationName: string
  /** Whoever entered their PIN last, while that entry lasts. */
  acting: ActingPerson | null
}

export interface ActingPerson {
  personId: string
  displayName: string
  /** When the PIN entry runs out unless something is done first. */
  until: string
  /** When the turn ends whatever is done, TURN_MAX_MINUTES after the PIN was entered. `until` never passes it. */
  turnEnds: string
}

/** Someone who may enter a PIN on a device: their name and nothing more. */
export interface DevicePerson {
  personId: string
  displayName: string
}

export interface DevicePeopleResponse {
  people: DevicePerson[]
}

export interface UnlockResponse {
  acting: ActingPerson
}

/** Whoever is acting on the device after it was told they are still at it, or null once nobody is. */
export interface StillActingResponse {
  acting: ActingPerson | null
}

/** A shared device as a manager sees it in the list. */
export interface DeviceView {
  id: string
  name: string
  locationId: string
  locationName: string
  enrolledBy: string | null
  createdAt: string
}

export interface DevicesResponse {
  devices: DeviceView[]
}

export interface PinStatusResponse {
  set: boolean
}

/**
 * How one person's Google calendar stands. `waiting` covers a calendar not
 * made yet and changes not sent yet, which the app keeps trying. `failed`
 * needs the owner: a change stopped after its last attempt, or Google would
 * not share with the person's address.
 */
export type CalendarLinkState = 'linked' | 'waiting' | 'failed'

/**
 * Why a calendar is not up to date. `address_refused`: Google would not share
 * with the person's email, so it is probably not a Google account.
 * `google_unavailable`: Google did not answer. `google_forbidden`: Google said
 * the connected account lacks a permission. `event_conflict`: Google holds the
 * shift's event id in a state the app cannot update. `calendar_missing`: the
 * person's calendar is not there yet, or Google could not find it.
 * `google_rejected`: Google refused a change for another reason.
 */
export type CalendarProblem = 'address_refused' | 'google_unavailable' | 'google_forbidden' | 'event_conflict' | 'calendar_missing' | 'google_rejected'

export interface CalendarPersonStatus {
  id: string
  displayName: string
  email: string
  state: CalendarLinkState
  problem: CalendarProblem | null
}

export interface CalendarStatusResponse {
  /**
   * Null while no Google account is connected. `reconnect` means Google stopped accepting the app's access.
   * `leftBehind` lists accounts this one replaced: their staff calendars stay there, shared and no longer updated.
   */
  connection: { email: string; state: 'connected' | 'reconnect'; connectedAt: string; leftBehind: string[] } | null
  /** Changes waiting to reach Google, which the app keeps trying. */
  pending: number
  /** Changes that stopped after their last attempt. Resync tries them again. */
  failed: number
  people: CalendarPersonStatus[]
}

/** How a Google Calendar connection attempt ended. The settings page turns each into a sentence. */
export type CalendarConnectResult = 'connected' | 'cancelled' | 'expired' | 'google' | 'no_refresh' | 'scopes'

/** Where the browser goes to ask Google for the calendar permissions. */
export interface CalendarConnectStart {
  url: string
}

/** What the import page offers for matching: everyone, those who have left included, and every location. */
export interface ImportContextResponse {
  people: Array<{ id: string; name: string; email: string; state: PersonState }>
  locations: Array<{ id: string; name: string; archived: boolean }>
  today: IsoDate
  /** True while a Google account is connected, so upcoming imported shifts in published weeks reach calendars. */
  calendarConnected: boolean
}

/** How a value in the file found its person or location: as written, ignoring case and spaces, by email, or by the owner's choice. */
export type ImportMatch = 'exact' | 'loose' | 'email' | 'chosen' | 'skipped' | 'ambiguous' | 'none'

export interface ImportValueMatch {
  value: string
  id: string | null
  how: ImportMatch
}

/** The state of the week an imported shift goes into. A week that does not exist yet is made published when it is over, and draft otherwise. */
export type ImportWeekState = 'published' | 'draft'

/**
 * What staff see once the shift is imported. `visible`: today or later in a
 * week that is already published, so staff see it straight away. `draft`: in
 * a draft week, seen by nobody but managers until it is published.
 * `history`: before today in a published week.
 */
export type ImportLanding = 'visible' | 'draft' | 'history'

export type ImportRowResult =
  | {
      line: number
      status: 'create'
      date: IsoDate
      personId: string
      locationId: string
      starts: Minutes
      ends: Minutes
      week: ImportWeekState
      lands: ImportLanding
      /** What it meets in the app: another shift, time off, or (for an upcoming shift) availability. It is imported all the same, and flagged. */
      conflicts: Conflict['kind'][]
      /** True when it is upcoming, in a published week, with a calendar connected: the one kind of imported shift that reaches a calendar. */
      toCalendar: boolean
    }
  /** The person already has a shift starting then that day, or the file lists the same shift on an earlier row. */
  | { line: number; status: 'exists'; repeatOf: number | null }
  | { line: number; status: 'unreadable'; problems: string[] }
  /** A name or location the owner has not matched yet. */
  | { line: number; status: 'unmatched'; person: string | null; location: string | null }
  /** The owner chose to skip this name or location, or the app cannot take the shift. */
  | { line: number; status: 'skipped'; reason: string }

export interface ImportPreviewResponse {
  rows: ImportRowResult[]
  people: ImportValueMatch[]
  locations: ImportValueMatch[]
}

export interface ImportCommitResponse {
  created: number
  existing: number
  flagged: number
  /** Rows that were unreadable, unmatched or skipped in this part of the file. */
  notImported: number
  /** The shifts added, by what staff see of them, as they landed. A week published since the check moves shifts from draft to visible. */
  lands: Record<ImportLanding, number>
}
