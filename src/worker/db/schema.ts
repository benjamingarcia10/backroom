import { sql } from 'drizzle-orm'
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import type { ModuleId, PayPeriod, PersonState, Role, TimeOffState, TradeState, WeekState } from '../../shared/domain.ts'
import type { LogFieldKind, LogValue } from '../../shared/log.ts'

const utcNow = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`

export const business = sqliteTable('business', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
  timeZone: text('time_zone').notNull(),
  weekStart: integer('week_start').notNull().default(1),
  payPeriod: text('pay_period').$type<PayPeriod>().notNull().default('biweekly'),
  payPeriodAnchor: text('pay_period_anchor'),
  modules: text('modules', { mode: 'json' }).$type<ModuleId[]>().notNull().default([]),
  createdAt: text('created_at').notNull().default(utcNow),
  updatedAt: text('updated_at').notNull().default(utcNow),
})

export const location = sqliteTable('location', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  address: text('address'),
  position: integer('position').notNull().default(0),
  archivedAt: text('archived_at'),
  createdAt: text('created_at').notNull().default(utcNow),
})

export const locationHours = sqliteTable(
  'location_hours',
  {
    locationId: text('location_id')
      .notNull()
      .references(() => location.id, { onDelete: 'cascade' }),
    weekday: integer('weekday').notNull(),
    opens: integer('opens').notNull(),
    closes: integer('closes').notNull(),
  },
  (table) => [primaryKey({ columns: [table.locationId, table.weekday] })],
)

export const person = sqliteTable('person', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  role: text('role').$type<Role>().notNull(),
  state: text('state').$type<PersonState>().notNull().default('invited'),
  pinHash: text('pin_hash'),
  pinSalt: text('pin_salt'),
  pinFailures: integer('pin_failures').notNull().default(0),
  pinLockedUntil: text('pin_locked_until'),
  googleSub: text('google_sub'),
  createdAt: text('created_at').notNull().default(utcNow),
  updatedAt: text('updated_at').notNull().default(utcNow),
})

export const session = sqliteTable(
  'session',
  {
    id: text('id').primaryKey(),
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull().default(utcNow),
    expiresAt: text('expires_at').notNull(),
  },
  (table) => [
    index('session_person_idx').on(table.personId),
    index('session_expires_idx').on(table.expiresAt),
  ],
)

export const auditEvent = sqliteTable(
  'audit_event',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: text('at').notNull().default(utcNow),
    actorPersonId: text('actor_person_id').references(() => person.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    entity: text('entity').notNull(),
    entityId: text('entity_id'),
    detail: text('detail', { mode: 'json' }).$type<Record<string, unknown>>(),
    deviceId: text('device_id').references(() => device.id, { onDelete: 'set null' }),
  },
  (table) => [
    index('audit_event_entity_idx').on(table.entity, table.entityId),
    index('audit_event_at_idx').on(table.at),
  ],
)

export const shiftTemplate = sqliteTable('shift_template', {
  id: text('id').primaryKey(),
  locationId: text('location_id').references(() => location.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  starts: integer('starts').notNull(),
  ends: integer('ends').notNull(),
  /** Bit 0 is Sunday. See `src/shared/tasks.ts`. */
  weekdays: integer('weekdays').notNull().default(127),
  position: integer('position').notNull().default(0),
  createdAt: text('created_at').notNull().default(utcNow),
})

export const announcement = sqliteTable(
  'announcement',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
    expiresOn: text('expires_on'),
    authorPersonId: text('author_person_id').references(() => person.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    index('announcement_feed_idx').on(table.pinned, table.createdAt),
    index('announcement_expires_idx').on(table.expiresOn),
  ],
)

export const announcementAck = sqliteTable(
  'announcement_ack',
  {
    announcementId: text('announcement_id')
      .notNull()
      .references(() => announcement.id, { onDelete: 'cascade' }),
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    at: text('at').notNull().default(utcNow),
  },
  (table) => [
    primaryKey({ columns: [table.announcementId, table.personId] }),
    index('announcement_ack_person_idx').on(table.personId),
  ],
)

export const handbookPage = sqliteTable(
  'handbook_page',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    position: integer('position').notNull().default(0),
    revision: integer('revision').notNull().default(0),
    updatedByPersonId: text('updated_by_person_id').references(() => person.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [index('handbook_page_position_idx').on(table.position)],
)

export const specialDay = sqliteTable(
  'special_day',
  {
    id: text('id').primaryKey(),
    locationId: text('location_id').references(() => location.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    label: text('label').notNull(),
    opens: integer('opens'),
    closes: integer('closes'),
    createdAt: text('created_at').notNull().default(utcNow),
  },
  (table) => [index('special_day_date_idx').on(table.date)],
)

export const scheduleWeek = sqliteTable(
  'schedule_week',
  {
    id: text('id').primaryKey(),
    locationId: text('location_id')
      .notNull()
      .references(() => location.id, { onDelete: 'cascade' }),
    weekStart: text('week_start').notNull(),
    state: text('state').$type<WeekState>().notNull().default('draft'),
    publishedAt: text('published_at'),
    publishedBy: text('published_by').references(() => person.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [uniqueIndex('schedule_week_place_idx').on(table.locationId, table.weekStart)],
)

export const shift = sqliteTable(
  'shift',
  {
    id: text('id').primaryKey(),
    weekId: text('week_id')
      .notNull()
      .references(() => scheduleWeek.id, { onDelete: 'cascade' }),
    personId: text('person_id')
      .notNull()
      .references(() => person.id),
    date: text('date').notNull(),
    starts: integer('starts').notNull(),
    ends: integer('ends').notNull(),
    note: text('note'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    index('shift_week_idx').on(table.weekId),
    index('shift_person_date_idx').on(table.personId, table.date),
    index('shift_date_idx').on(table.date),
  ],
)

export const availabilityRule = sqliteTable(
  'availability_rule',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    weekday: integer('weekday').notNull(),
    kind: text('kind').$type<'unavailable' | 'window'>().notNull(),
    starts: integer('starts'),
    ends: integer('ends'),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [primaryKey({ columns: [table.personId, table.weekday] })],
)

export const timeOff = sqliteTable(
  'time_off',
  {
    id: text('id').primaryKey(),
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    firstDay: text('first_day').notNull(),
    lastDay: text('last_day').notNull(),
    note: text('note'),
    state: text('state').$type<TimeOffState>().notNull().default('requested'),
    decidedBy: text('decided_by').references(() => person.id, { onDelete: 'set null' }),
    decidedAt: text('decided_at'),
    decisionNote: text('decision_note'),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [index('time_off_person_idx').on(table.personId, table.firstDay), index('time_off_state_idx').on(table.state, table.lastDay)],
)

export const checklistTemplate = sqliteTable(
  'checklist_template',
  {
    id: text('id').primaryKey(),
    locationId: text('location_id')
      .notNull()
      .references(() => location.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** Bit 0 is Sunday. See `src/shared/tasks.ts`. */
    weekdays: integer('weekdays').notNull().default(127),
    position: integer('position').notNull().default(0),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [index('checklist_template_location_idx').on(table.locationId)],
)

export const checklistItem = sqliteTable(
  'checklist_item',
  {
    id: text('id').primaryKey(),
    templateId: text('template_id')
      .notNull()
      .references(() => checklistTemplate.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    position: integer('position').notNull(),
  },
  (table) => [index('checklist_item_template_idx').on(table.templateId, table.position)],
)

export const checklistRun = sqliteTable(
  'checklist_run',
  {
    id: text('id').primaryKey(),
    templateId: text('template_id').references(() => checklistTemplate.id, { onDelete: 'set null' }),
    locationId: text('location_id')
      .notNull()
      .references(() => location.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    name: text('name').notNull(),
    position: integer('position').notNull().default(0),
    createdAt: text('created_at').notNull().default(utcNow),
  },
  (table) => [uniqueIndex('checklist_run_day_idx').on(table.templateId, table.date), index('checklist_run_date_idx').on(table.date)],
)

export const checklistRunItem = sqliteTable(
  'checklist_run_item',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => checklistRun.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    position: integer('position').notNull(),
    doneBy: text('done_by').references(() => person.id, { onDelete: 'set null' }),
    doneAt: text('done_at'),
  },
  (table) => [index('checklist_run_item_run_idx').on(table.runId, table.position)],
)

export const recurringTask = sqliteTable('recurring_task', {
  id: text('id').primaryKey(),
  locationId: text('location_id')
    .notNull()
    .references(() => location.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  weekdays: integer('weekdays').notNull(),
  createdBy: text('created_by').references(() => person.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull().default(utcNow),
  removedAt: text('removed_at'),
})

export const task = sqliteTable(
  'task',
  {
    id: text('id').primaryKey(),
    locationId: text('location_id')
      .notNull()
      .references(() => location.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    title: text('title').notNull(),
    shiftId: text('shift_id').references(() => shift.id, { onDelete: 'set null' }),
    recurringTaskId: text('recurring_task_id').references(() => recurringTask.id, { onDelete: 'set null' }),
    doneBy: text('done_by').references(() => person.id, { onDelete: 'set null' }),
    doneAt: text('done_at'),
    createdBy: text('created_by').references(() => person.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(utcNow),
    removedAt: text('removed_at'),
  },
  (table) => [
    index('task_date_idx').on(table.date),
    index('task_shift_idx').on(table.shiftId),
    uniqueIndex('task_recurring_day_idx').on(table.recurringTaskId, table.date),
  ],
)

export const trade = sqliteTable(
  'trade',
  {
    id: text('id').primaryKey(),
    shiftId: text('shift_id')
      .notNull()
      .references(() => shift.id, { onDelete: 'cascade' }),
    shiftVersion: integer('shift_version').notNull(),
    fromPersonId: text('from_person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    toPersonId: text('to_person_id').references(() => person.id, { onDelete: 'cascade' }),
    takerId: text('taker_id').references(() => person.id, { onDelete: 'set null' }),
    note: text('note'),
    state: text('state').$type<TradeState>().notNull().default('offered'),
    decidedBy: text('decided_by').references(() => person.id, { onDelete: 'set null' }),
    decidedAt: text('decided_at'),
    decisionNote: text('decision_note'),
    createdAt: text('created_at').notNull().default(utcNow),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    uniqueIndex('trade_open_shift_idx').on(table.shiftId).where(sql`state IN ('offered', 'accepted')`),
    index('trade_state_idx').on(table.state, table.updatedAt),
    index('trade_from_idx').on(table.fromPersonId),
    index('trade_taker_idx').on(table.takerId),
  ],
)

export const logField = sqliteTable('log_field', {
  id: text('id').primaryKey(),
  label: text('label').notNull(),
  kind: text('kind').$type<LogFieldKind>().notNull(),
  required: integer('required', { mode: 'boolean' }).notNull().default(false),
  min: real('min'),
  max: real('max'),
  position: integer('position').notNull().default(0),
  archivedAt: text('archived_at'),
  createdAt: text('created_at').notNull().default(utcNow),
  updatedAt: text('updated_at').notNull().default(utcNow),
})

export const logEntry = sqliteTable(
  'log_entry',
  {
    id: text('id').primaryKey(),
    fieldId: text('field_id')
      .notNull()
      .references(() => logField.id),
    date: text('date').notNull(),
    personId: text('person_id')
      .notNull()
      .references(() => person.id),
    locationId: text('location_id')
      .notNull()
      .references(() => location.id, { onDelete: 'cascade' }),
    value: text('value', { mode: 'json' }).$type<LogValue>().notNull(),
    updatedBy: text('updated_by').references(() => person.id, { onDelete: 'set null' }),
    updatedAt: text('updated_at').notNull().default(utcNow),
  },
  (table) => [
    uniqueIndex('log_entry_key_idx').on(table.fieldId, table.date, table.personId, table.locationId),
    index('log_entry_date_idx').on(table.date),
  ],
)

export const device = sqliteTable('device', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  locationId: text('location_id')
    .notNull()
    .references(() => location.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').unique(),
  enrolledBy: text('enrolled_by').references(() => person.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull().default(utcNow),
  expiresAt: text('expires_at').notNull(),
  revokedAt: text('revoked_at'),
  actingPersonId: text('acting_person_id').references(() => person.id, { onDelete: 'set null' }),
  actingUntil: text('acting_until'),
  actingTurnEnds: text('acting_turn_ends'),
  pinFailures: integer('pin_failures').notNull().default(0),
  pinWindowEnds: text('pin_window_ends'),
  pinLockedUntil: text('pin_locked_until'),
})

/** The fingerprint of the copy this database belongs to. One row at most; see `src/worker/deployment.ts`. */
export const deployment = sqliteTable('deployment', {
  id: integer('id').primaryKey(),
  fingerprint: text('fingerprint').notNull(),
  claimedAt: text('claimed_at').notNull().default(utcNow),
})

/** Written by the setup and deploy scripts, never by the Worker: the name of the copy this database was set up for. */
export const databaseOwner = sqliteTable('database_owner', {
  id: integer('id').primaryKey(),
  worker: text('worker').notNull(),
  stampedAt: text('stamped_at').notNull().default(utcNow),
})

export const calendarAccount = sqliteTable('calendar_account', {
  id: integer('id').primaryKey(),
  email: text('email').notNull(),
  /** Sealed by `src/worker/calendar/crypto.ts`. */
  refreshToken: text('refresh_token').notNull(),
  /** Sealed by `src/worker/calendar/crypto.ts`. */
  accessToken: text('access_token'),
  accessExpiresAt: text('access_expires_at'),
  state: text('state').$type<'connected' | 'reconnect'>().notNull().default('connected'),
  connectedBy: text('connected_by').references(() => person.id, { onDelete: 'set null' }),
  connectedAt: text('connected_at').notNull().default(utcNow),
  pausedUntil: text('paused_until'),
  /** Accounts this one replaced, whose calendars were left in them. */
  leftBehind: text('left_behind', { mode: 'json' }).$type<string[]>().notNull().default([]),
})

export const calendarLink = sqliteTable('calendar_link', {
  personId: text('person_id')
    .primaryKey()
    .references(() => person.id, { onDelete: 'cascade' }),
  accountEmail: text('account_email').notNull(),
  calendarId: text('calendar_id').notNull(),
  summary: text('summary').notNull(),
  sharedWith: text('shared_with'),
  problem: text('problem').$type<'address_refused'>(),
  updatedAt: text('updated_at').notNull().default(utcNow),
})

export const calendarEvent = sqliteTable(
  'calendar_event',
  {
    shiftId: text('shift_id').notNull(),
    calendarId: text('calendar_id').notNull(),
    body: text('body'),
  },
  (table) => [primaryKey({ columns: [table.shiftId, table.calendarId] }), index('calendar_event_calendar_idx').on(table.calendarId)],
)

export const syncOutbox = sqliteTable(
  'sync_outbox',
  {
    kind: text('kind').$type<'person' | 'shift'>().notNull(),
    subjectId: text('subject_id').notNull(),
    generation: integer('generation').notNull().default(1),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: text('next_attempt_at').notNull().default(''),
    claim: text('claim'),
    lastError: text('last_error'),
    createdAt: text('created_at').notNull().default(utcNow),
    failedAt: text('failed_at'),
  },
  (table) => [primaryKey({ columns: [table.kind, table.subjectId] }), index('sync_outbox_due_idx').on(table.nextAttemptAt).where(sql`failed_at IS NULL`)],
)
