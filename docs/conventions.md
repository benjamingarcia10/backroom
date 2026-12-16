# Conventions for builders

Read this before adding to the app. Each convention names the one place to add a thing.

## Toolchain

- Node 24 or later. Scripts run as native TypeScript, with no tsx.
- Wrangler with `wrangler.jsonc`. `@cloudflare/vite-plugin` stays on 1.x, because 2.x requires a `cf` project, and the deploy button ignores the `deploy` script and secret prompts for `cf` projects.
- Lint is oxlint. Tests are Vitest 5 with `@cloudflare/vitest-plugin`. Browser tests are Playwright on Chromium.
- `database_id` is omitted from `wrangler.jsonc` on purpose, for the deploy button.

## Add a route

- Create `src/worker/routes/<name>.ts` that exports `router().get(...)`, using `router` from `src/worker/app.ts`.
- Add one `.route('/<name>', x)` line in `src/worker/api.ts`.
- Declare who may call the route. See the next section. A route with no declaration is refused and fails the tests.
- Put response types in `src/shared/api.ts`.
- Get the database with `database(c.env)` from `src/worker/db/client.ts`.
- Put the request body's schema in `src/shared/schemas.ts` and parse it at the route with `body(schema)` from `src/worker/validate.ts`. Read it with `c.req.valid('json')`. Write each message for the person who typed the value, because the form shows it under the field.
- Parse a query string the same way, with `query(schema)` from `src/worker/validate.ts`, and read it with `c.req.valid('query')`. Never read a raw query value and fall back to a default when it is malformed.
- Refuse with `refuse(c, status, code, message, fields?)` from `src/worker/app.ts`. Every error body has that one shape.
- The roles test tries every route as every role with `none` in place of each `:id`, and expects an allowed role never to get 401 or 403. So a route that takes an id looks the record up first and answers 404 before it decides whether this person may touch it.

## Declare a route's role and module

- The first handler of every route is `allow(...)` from `src/worker/auth/guard.ts`.
  - `allow({ role: 'manager' })` lets managers and owners in.
  - `allow({ role: 'staff', module: 'handbook' })` also answers 404 while the business has that module switched off.
  - `allow({ public: true })` is for the few routes a signed-out visitor needs. Such a route gets no viewer.
  - `allow({ role: 'owner', beforeSetup: true })` is for a route that must work before the wizard has run. Every other route answers 409 until then.
- After `allow` with a role, `c.var.viewer` is the signed-in person and `c.var.business` is the business row. Both are typed as present.
- `requireRole` in the same file is the only place that compares roles. A route never checks `viewer.role` to decide access to the route itself. A rule about one record, such as who may edit whom, lives in `src/shared/domain.ts` so the page can apply the same rule.
- That test proves each route enforces what it declared. It cannot know what you meant to declare, so each feature's own test also states who is refused, as `test/worker/people.test.ts` does for staff.
- Never add a route to `test/worker/roles.test.ts` by hand. That test reads every route from the app and tries each one signed out, as staff, as a manager and as an owner, with its module off, and before setup.
- A request that changes something must carry this app's own `Origin`. Browsers send it. A test or a script must set it.

## Modules

- `src/shared/modules.ts` is the registry. Each entry has a label, a description, the modules it requires and whether the wizard starts with it on.
- The navigation, the guard and the Settings page all read the registry. Every module of the first release already has an entry, so a phase adds behaviour behind an existing id.
- To put a page behind a module, set `module` on its entry in `src/app/shell/nav.ts`. To put a route behind it, set `module` in `allow(...)`.
- Store a module choice through `normalizeModules`, which drops a module whose requirement is off.

## Dates and times

- Use `src/shared/time.ts` for every date and time. Do not call `new Date()` arithmetic or `toLocaleString` in a page or a route.
- A date is an ISO string in the business time zone. A time of day is minutes from midnight. An end at or below the start means the next day.
- `todayIn(timeZone)` is today for the business. `weekOf(date, weekStart)` is the week. `addDays`, `daysBetween` and `weekdayOf` do date arithmetic and never involve a time zone.
- `zonedInstant(date, minutes, timeZone)` and `shiftInstants(...)` turn stored values into real instants. `zonedParts(instant, timeZone)` goes the other way. These handle the daylight saving days.
- `spanMinutes` is a shift's length on the clock. `elapsedMinutes` is the time that really passes, which differs on a daylight saving night. It answers from the clock times on any day with no change of offset nearby, so it is cheap enough to call for hundreds of shifts.
- Show values with `formatDate`, `formatDateRange`, `formatTime`, `formatTimeRange`, `formatInstant`, `formatDuration` and `weekdayName`.
- A time input holds `HH:MM`. Convert with `parseTimeInput` and `toTimeInput`.
- `src/shared/payPeriod.ts` has `payPeriodContaining(date, business)`, and `payPeriodBefore` and `payPeriodAfter` to step from one period to the next. It is the only place with period rules. Do not add a second one.

## Record a change in the audit trail

- Build the row with `audit(db, c.var.viewer, { action, entity, entityId, detail })` from `src/worker/audit.ts`.
- Put it in the same `db.batch([...])` as the change, so the two succeed or fail together.
- Name the action `entity.verb`, such as `shift.updated`. Never put a secret or a token in `detail`.
- After a statement that may change nothing, such as an update that names the version it expects, use `auditIfChanged` in place of `audit`. It writes the record only when that statement changed a row.

## State machines

- A state column changes only through its module, such as `nextPersonState` in `src/worker/people/state.ts`. A route asks the module for the next state and refuses when it answers null.

## Schedule

- Every write to `shift` and `schedule_week` goes through `src/worker/schedule/shifts.ts`: `createShift`, `updateShift`, `removeShift`, `publishWeek` and `copyWeek`. A route or a later feature never writes either table itself. A trade reassigns a shift by calling `updateShift` with the shift's current version.
- Each of those describes what it did as a `ScheduleChange` and hands it to `commit` in the same file, which stores it with its audit record in one batch. Whatever must follow every schedule change, such as a calendar outbox row, is added in `commit` and nowhere else. A change carries `published`, which says whether staff can see it.
- Each returns an `Outcome`: the value, or a `Refusal` with a status, a code and a message. The route passes a refusal to `refuse`. The codes are `stale`, `closed`, `conflicts`, `published`, `not_empty` and `nothing_to_copy`. A closed special day is the only hard refusal about where a shift sits. Everything else is a conflict, described in the next section.
- `copyWeek` writes its rows with `insertCopies`, which binds the values in `COPIED_KEYS` and derives its chunk size from their count, because D1 binds at most 100 values in one statement. A new column on `shift` goes in `COPIED_KEYS` or in the expressions of `insertCopies`. Its first insert checks inside the batch that the week is still an empty draft, and each later insert and the audit record follow with `changes() > 0`.
- A shift has a `version`. An edit sends back the version it read, and a save that names an old one answers 409 `stale`. A statement that names the version or state it expects may change nothing, so follow it with `auditIfChanged` from `src/worker/audit.ts`, or set `conditional: true` on the write in `commit`. Any statement placed after it can guard itself the same way, with `WHERE changes() > 0`.
- Read the schedule with `src/worker/schedule/read.ts`. `loadWeek` answers one location's week in one round trip. `publishedShifts({ from, to, personId })` answers the shifts staff can see, at every location, and is the source for hours.
- Hours are never stored. `shiftMinutes(shift, timeZone)` in `src/shared/schedule.ts` is the one function for the minutes a shift is worth, with `minutesByPerson`, `minutesByDay` and `totalMinutes` beside it. Worker code imports them from `src/worker/schedule/hours.ts`. The same file in `src/shared` has `shiftsOverlap`, `specialDayFor` and `isClosure`.
- `publishedShiftsStatement` in `read.ts` is the same read as a statement, for a `db.batch` with others. Turn its rows into shifts with `toMyShift`.
- A read by date range uses `shift_date_idx`. A read for one person uses `shift_person_date_idx`.
- A week's id is `weekIdOf(locationId, weekStart)`. A week with no row is an empty draft, so a query must not assume the row exists. A week changes state only through `nextWeekState` in `src/worker/schedule/week.ts`.
- On the client, `src/app/pages/Schedule/data.ts` has the queries and changes: `useWeek`, `useMyShifts`, `useWorkplace` and `useWeekMutations`. The changes show at once, are undone when the Worker refuses, and reach the Worker one at a time. Call them with `mutateAsync`, so a refusal reaches its `catch` even after the component that asked has gone.
- `GET /api/schedule/mine` takes `from` (today when left out) and an optional `to`, parsed with `myShiftsQuerySchema`, at most `MY_SHIFTS_MAX_DAYS` apart. `useMyShifts` reads from today on; `useMyShiftsBetween(from, to)` reads one month for `MyCalendar`. Month arithmetic is `monthStartOf`, `addMonths`, `monthWeeks` and `formatMonth` in `src/shared/time.ts`.
- `WeekGrid`, `DayList`, `ShiftEditor`, `MyShifts` and `MyCalendar` live in the same folder. `MyShifts` switches between the list and the calendar and remembers the choice in `localStorage`. `shiftLabel` in `labels.ts` is the sentence a screen reader hears for a shift: person, day, times, hours. Use it wherever a shift is shown.
- `useMediaQuery(LAPTOP)` from `src/app/lib/useMediaQuery.ts` picks between a laptop layout and a phone layout when the two are different components. Use CSS when one component only needs restyling.
- `formatTimeRangeShort` in `src/shared/time.ts` writes `9 AM – 1:30 PM` for a tight space. Keep the full times in the accessible name.
- In browser tests, `e2e/support/schedule.ts` has `seedWeek`, `openWeek`, `startShift`, `gridCell`, `shift` and `total`, and a `WEEK` far from the demo's own weeks.
- A fixture's `schedule` places weeks relative to the day it is seeded, so the demo always has a current week.

## Hours

- `hoursReport(db, query, timeZone)` in `src/worker/schedule/hours.ts` is the hours of one pay period: each person's published shifts with the minutes of each, their total, and the draft weeks it left out. `GET /api/hours` serves it and `GET /api/hours/export` serves it as CSV. Neither stores anything.
- A shift counts in the period of its start date. Draft weeks never count.
- `hoursReport` returns an `Outcome`. It refuses a location or a person that does not exist (404) and a period of more than `HOURS_SHIFT_LIMIT` shifts (422 `too_many_shifts`), so a payroll total is never empty or short without a reason. The routes parse their query with `hoursQuerySchema`, and a date that is no real day is a 400.
- Whether a viewer may see a person's hours is `canSeeHoursOf` in `src/shared/domain.ts`.
- Show hours as `formatHours` from `src/app/pages/Schedule/labels.ts` for reading and `decimalHours` from `src/shared/schedule.ts` for payroll. The CSV uses `decimalHours` too, so the page and the file agree.
- Write a CSV value with `csvCell` from `src/worker/schedule/hoursCsv.ts`. It quotes what needs quoting and stops a value from starting a spreadsheet formula.
- A future clock in and clock out replaces scheduled times with actual ones inside `hoursReport`. Its callers and the page need not change.
- The client's hours query sits under the `['schedule']` key, so every schedule change refetches it. In browser tests, `e2e/support/hours.ts` has `PERIOD`, `NEXT_PERIOD`, `openHours`, `personTotal`, `showShifts` and `minutesIn`.
- A route may answer a file, such as a CSV. `test/worker/roles.test.ts` reads every answer with `codeOf` from `test/worker/support.ts`, which accepts a body that is not JSON only with a success status, because every refusal is JSON. A route that ends at a page by design, such as the OAuth callback, is listed in that test's `REDIRECTS` and must redirect to a path of the app.

## Conflicts

- A conflict is a warning a manager may save over. There are three kinds: `double_booking`, `time_off` and `availability`. The type is `Conflict` in `src/shared/conflicts.ts`.
- Ask for conflicts with `findConflicts(subjects, { shifts, rules, timeOff })`. It is pure. Worker code imports it from `src/worker/schedule/conflicts.ts`, and a page imports the same function from `src/shared/conflicts.ts`. `conflictReason(conflict, personName)` is the sentence to show.
- Read what it needs with `availabilityOf(db, personIds?)` and `approvedTimeOffBetween(db, from, to, personIds?)` in `src/worker/schedule/read.ts`. Only approved time off counts.
- `createShift` and `updateShift` refuse a shift that has conflicts with 409, code `conflicts`, and the list in `error.conflicts`. The same request with `override: true` in its body is stored, and the audit record lists the kinds in `overrode`. A trade that reassigns a shift goes through `updateShift`, so it gets the same check. Decide there whether the approving manager's yes counts as the override.
- A check whose answer staff see counts only shifts on published weeks: `conflictsIfWorkedBy` (offering a shift by name, accepting one), `freeCoworkers`, and the trades list and its count. Staff must not learn of a draft week, their own shifts on it included. `onPublishedWeek` in `src/worker/schedule/read.ts` is that rule. A manager's save and a trade's approval still count every shift.
- `copyWeek` copies a conflicting shift and counts it in `flagged`. It never asks.
- `loadWeek` answers `timeOff`, `availability` and `conflicts` for a manager and three empty lists for staff. `conflicts` covers every shift of the week, counting shifts at other locations and on the day either side.
- On the client, `heldConflicts(error)` in `Schedule/data.ts` returns the conflicts of a refused save, or null. `create` and `update` take `override`. Show reasons with `<ConflictNotice>` and `reasonsFor(conflicts, week)`. `reasonsByShift(week)` and `withReasons(label, reasons)` in `labels.ts` mark a shift on screen, and `dayNote(week, personId, date)` says in a few words why a day is blocked for a person.

## Time off and availability

- `time_off.state` changes only in `src/worker/schedule/timeoff.ts`. `nextTimeOffState(state, event)` is the state machine, with the events `approve`, `decline` and `cancel`. `requestTimeOff` and `decideTimeOff` are the only writes. Both name the state they expect inside the statement, so two answers at once cannot both land.
- Who may answer is `canDecideTimeOff(actor, request)` in `src/shared/domain.ts`: a manager for staff, an owner for anyone. The person who asked may cancel, except approved time off whose days have all passed. Whoever could have answered may always cancel. That rule is `canCancelTimeOff` in the same file, and the page hides Cancel by it.
- Time off is whole days, `first_day` to `last_day` inclusive. `shiftMeetsTimeOff(shift, timeOff)` says whether a shift touches them, counting a shift that runs past midnight.
- `availability_rule` has at most one row per person and weekday, of kind `unavailable` or `window`. A weekday with no row is available all day. A window whose end is at or below its start runs past midnight. `PUT /api/availability/:personId` replaces the person's whole week. `canEditAvailability` says who may.
- The routes are `/api/timeoff` and `/api/availability`, both behind the `time_off` module.
- On the client, `usePendingTimeOffCount(manages)` in `src/app/pages/TimeOff/data.ts` is the number of requests on the Time off page. The navigation's Time off count comes from the pulse instead, and counts only the requests the viewer may answer by `canDecideTimeOff`.
- The Time off page holds three views behind `?view=`: `approvals`, `mine` and `availability`. The availability editor lives in `src/app/pages/Availability/`.
- In browser tests, `seedTimeOff` and `openTimeOff` are in `e2e/support/schedule.ts`.

## Scheduled jobs

- `src/worker/cron.ts` holds the list of jobs. Each is `{ name, everyMinutes, run(env, scheduledTime) }`. The cron ticks every minute; a job with `everyMinutes: 5` runs when the scheduled minute is a multiple of five. Add one entry to schedule a job, and keep the busiest tick's subrequest count in that file's comment under 50.
- A job must be safe to run again for the same moment. Key what it creates by date (and template, or whatever it copies from) with a unique index, and insert with `onConflictDoNothing()`, so a rerun creates nothing.
- A date in a job is the business's date: `todayIn(business.timeZone, scheduledTime)`. Never the UTC date of `scheduledTime`.
- One failing job is logged and does not stop the jobs after it.
- `runCronJobs(env, date)` runs every job from a Worker test. In browser tests, `runCron(at)` from `e2e/support/tasks.ts` triggers the real scheduled handler through the local runtime at any instant. Keep that instant in the past: the same tick deletes sessions that have expired by then.

## The acting person

- `actingPerson(c)` in `src/worker/auth/acting.ts` is the person an action is recorded under, such as who ticked an item. Today it is the signed-in viewer. Shared-tablet mode makes it the person chosen by PIN, in that one function.
- A handler that records who did something on the shop floor reads `actingPerson(c)`, never `c.var.viewer`. Today the tick and task-completion routes do.

## Tasks and checklists

- Every write to the checklist tables goes through `src/worker/tasks/checklist.ts`, and every write to `task` and `recurring_task` through `src/worker/tasks/recurring.ts`. `src/worker/tasks/day.ts` reads a day and prepares it.
- A day is prepared by `prepareDayStatements(db, date)`: one checklist run per template that falls on the date's weekday and has steps, and one task per recurring task. The cron prepares today; `GET /api/tasks/today` prepares today too, in the same batch as its reads, for the minutes before the cron reaches a new day. Past days are only read.
- A run copies its template's name and steps when it is made. Editing or removing a template never changes a day that already has its run.
- Weekdays are stored as a bit set, bit 0 for Sunday. Use `weekdayMask`, `weekdaysOf` and `fallsOn` from `src/shared/tasks.ts`. A weekday does not depend on the business week start.
- `mayWorkOn` in `src/shared/domain.ts` is the one rule for who may tick an item or complete a task on a date at a location. A manager or owner may on any day. Anyone else needs a published shift there dated that day, and may work it all that day and until `WORK_GRACE_MINUTES` (120) after the shift ends, which can be on the next day, by `shiftDayOpen`. Times come from `src/shared/time.ts` in the business time zone. The Worker applies the rule through `mayWork` in `src/worker/tasks/outcome.ts`, and the Day response carries it per location as `canWork`.
- In a business with several locations, `GET /api/tasks/today` gives staff only the locations where they may work the day by `mayWorkOn`, so they see exactly the checklists they may tick. A task given to them sits on their shift, so it is always at one of those. Managers and owners, a business with one location, and a shared device (its own location) see as before. Today's Open today card follows the same idea in the page: staff in a business with several locations see where they work today, or where their next shift is, and no card when they have none.
- `GET /api/tasks/today` gives staff yesterday instead of today while their shift dated yesterday is still open by `shiftDayOpen`, so a closing shift past midnight can finish its checklist. The response's `date` then differs from `today`, and Today says so.
- When a shift moves to another day, `updateShift` moves its open tasks with it in the same batch. Done tasks keep the day they were done on. A task follows its shift's person through the join, so reassigning a shift needs no task write. Removing a shift leaves its tasks on the day as whole-day tasks.
- Ticking and completing send `{ done }`, a state and not a toggle, so a retry is harmless. Each writes its audit record only when the row changed.
- Inside a D1 batch, rows come back keyed by column name, so two joined columns with one name overwrite each other. Give each selected column its own name, as `tasksQuery` does.
- On the client, `src/app/pages/Today/data.ts` has `useToday`, `useDay`, `useTicks` and the changes. A tick goes through `saveTick` in `tickQueue.ts`: it shows at once, is marked failed on the row when the connection drops, and is sent again when the browser is back online. It carries the person who tapped, and on a shared device it is dropped when their turn ends. `TickRow` is the row to use for anything someone ticks off.

## Add a card to Today

- `src/app/pages/TodayPage.tsx` lays out the page as a grid of cards. Keep it short: put a feature's cards in a component of their own and add that component to the grid in one line, as `<TodayWork />` from `src/app/pages/Today/TodayWork.tsx` does.
- The component returns its cards as siblings, so they flow into the grid, and returns null while its module is off. Give a card `className` from a class that sets `grid-column: 1 / -1` inside `@container page (min-width: 44rem)` when it should span both columns.
- Fetch with a query hook that takes `enabled`, so a switched-off module makes no request.

## Reorder a list

- `ReorderList` from `src/app/ui/` puts rows in order by dragging a handle, or from the keyboard: Space picks a row up, the arrow keys move it, Space drops it and Escape puts it back. It announces each move. Give it `getKey`, `getName` and `renderItem`, and save the order it hands to `onReorder`.

## Add a page

- Create `src/app/pages/<Name>Page.tsx` with a default export that starts with `<PageHeader>`. A page with parts of its own gets a folder, `src/app/pages/<Name>/<Name>Page.tsx`.
- Add one entry in `src/app/shell/nav.ts` with `id`, `label`, `icon`, `path`, `minRole`, `module` and `load`. That entry drives the sidebar, the phone tabs, the More page and the router.
- The router mounts each entry at `path/*`, so sub-routes live inside the page.
- The first four visible entries are the phone tabs.
- Routes outside the navigation go in `src/app/routes.tsx`.
- Every page inside the shell has a signed-in person and a business. Read them with `useSession()` from `src/app/lib/bootstrap.ts`. The router sends a signed-out visitor to `/sign-in` and the owner of a fresh deployment to `/setup`.

## Show a count in the navigation

- Every count comes from the pulse, `GET /api/pulse`, which every open page polls. Add the count to `READINGS` in `src/worker/pulse.ts`: its key (a `PulseCount` in `src/shared/api.ts`), its module, who it applies to, a small indexed read that writes nothing, and how its rows become a number. Prove the read is indexed with `EXPLAIN QUERY PLAN` in a test, as `test/worker/pulse.test.ts` does for the unread count. Use the rule the page uses, from `src/shared/domain.ts` or the feature's own module. The readings run as one D1 batch, and `npm run perf -- pulse` holds the request to the free plan's CPU.
- Give the entry in `src/app/shell/nav.ts` a `badge`: the `count` key, the `area` its page keeps its queries under (such as `['trades']`), and `describe(count)`, the words a screen reader hears after the label, such as "3 unread". Show only what waits on the viewer.
- The sidebar shows the count beside the label, a phone tab shows it on the icon, and the More tab shows a dot when an entry inside it has one. The More page shows the count on the row.
- `usePulse` in `src/app/lib/pulse.ts` runs once, in the shell. It asks every 30 seconds while the page is visible, and once when the page becomes visible or the window regains focus. A page reads the last answer with `useNavBadges` or `useLastPulse`, never polls itself.
- A page that changes a count invalidates a key inside the entry's `area`; the shell sees that and asks the pulse again, so the count follows at once. A count that changes, by anyone, refreshes the queries in its area, so an open page shows other people's changes.
- The pulse also answers the bootstrap `version`. When it differs from the version the page booted with, the page reads bootstrap again, so the navigation and the router follow a module, name or role change. `bootstrapVersion` in `src/worker/routes/bootstrap.ts` is the one mark; add anything new that bootstrap returns and a page reads to what it hashes.
- A refusal with code `module_off` fires `MODULE_OFF_EVENT` in `src/app/lib/api.ts`, which reads bootstrap again too. A section that goes away while the person is on it moves them to Today with a toast; one that was never there reads as a missing page.
- Announcements keep `unreadAnnouncements` in `src/app/lib/unread.ts` for the Today card's list of posts.

## Show Markdown

- Render text a person typed with `renderMarkdown(source)` from `src/app/lib/markdown.ts`. It returns React elements and the page's headings. It never makes an HTML string, so raw HTML shows as the text that was typed.
- Links go through `safeHref`, which has one rule per form of link:
  - An absolute `http`, `https` or `mailto` link is kept as typed. Web links open in a new tab with `rel="noopener noreferrer"`.
  - A link to a heading on the same page, such as `#h-closing-up`, is kept as typed. The browser scrolls to the heading without a reload.
  - A path from the app's root, such as `/handbook/x?a=1#b`, is kept in its normalised form, as long as it stays on the app's own origin. Anything that resolves to another site is dropped, including `//host`, `/\\host` and `/.//host`.
  - A link relative to the current page, such as `?x=1`, `foo/bar` or `../x`, is dropped. The same text shows in the feed, the Today card and the editor's preview, so it would point somewhere different in each.
  - Any other scheme is dropped. A dropped link keeps its text.
- Images keep only absolute `https` sources.
- A `#` heading renders as a second level heading, because the page title is the only `h1`. Headings get ids such as `h-opening-steps`, which `headings` lists for an in-page contents list.
- Wrap the output in `<Prose>` from `src/app/ui/Markdown.tsx`, or use `<Markdown source>`. Use `size="reading"` for long text: 17 px with a 68 character measure.
- A Markdown field is `<MarkdownEditor>` from `src/app/ui/MarkdownEditor.tsx`, with formatting buttons and a preview. `layout="split"` puts the preview beside the text where there is room.
- Import these three files directly, never through `src/app/ui/index.ts`. They bring the parser, about 20 kB gzipped, which only the pages that show Markdown should download.

## Build a form

- Hold what the person types in a plain object, and check it with the same schema the route uses: `const errors = useFormErrors()` from `src/app/lib/form.ts`, then `errors.check(schema, value)`.
- Give each `<Field>` its message with `error={errors.error('path')}`, clear it in `onChange` with `errors.clear('path')`, and put `ref={errors.ref}` on the element that wraps the fields. A failed check then focuses the first invalid field.
- When the Worker refuses a save, call `errors.showServerErrors(error)`. It shows the field messages the Worker sent. If it returns false, show `failureMessage(error)` in a toast.
- A short form opens in `<FormSheet>`, which is a sheet on a phone and a dialog on a laptop. Open it with `useSheet()` from `src/app/lib/useSheet.ts` and give the form component `key={sheet.key}`, so each opening starts clean.
- Use native inputs with the right `type`, `inputMode`, `autoComplete` and `enterKeyHint`. Never disable the submit button to block a save.
- The fields for a business, a pay period, a location and a shift template live in `src/app/pages/Settings/forms/`. The wizard and Settings share them.

## User interface

- Import shared components from `src/app/ui/index.ts`.
- Use tokens from `src/app/styles/tokens.css` only. Use CSS modules and unprefixed properties.
- Put hover rules inside `@media (hover: hover) and (pointer: fine)`.
- The layout breakpoint is the literal 900px.
- In `Dialog` and `Sheet`, mark the initial focus with `data-autofocus`. React `autoFocus` does not work there.
- Fetch data with `api()` from `src/app/lib/api.ts` and TanStack Query.
- `/dev/ui` shows every shared component. Add new shared components to it. It exists in development and in the browser-test build (`--mode e2e`), never in a production build.
- A list of rows goes in `<Card flush>` with `<List>` and `<ListRow>`. An on or off setting is a `<Switch>`.

## Add a migration

- Add `migrations/000N_<name>.sql` and mirror it in `src/worker/db/schema.ts`.
- Migrations are additive only: new tables, new indexes, and new columns that are nullable or have a default. Never drop, rename or rewrite a table or a column, because a copy's database may be migrated by a newer build before its Worker is updated, and the older Worker must keep working on it.
- Each phase owns the migration number the plan gives it, so numbers can arrive out of order, such as 0009 before 0003. Wrangler and the tests apply whatever is missing in name order, and a gap is fine. Never renumber a migration another phase owns.
- Tests apply every migration through `env.TEST_MIGRATIONS`. Storage is isolated per test file, not per test.

## Add seed data

- Extend `Fixture` in `scripts/fixtures/types.ts`, add data to `scripts/fixtures/demo.ts`, and append upserts in `statements()` in `scripts/seed.ts`.
- Use fixed ids, upserts only, and `example.com` emails. Never use a real person or business.

## Extend the fake Google server

- Add state to `State` and one entry to `routes` in `scripts/fake-google-app.ts`. It is written against the web's `Request` and `Response`, so a Worker test runs it in-process with `useFakeGoogle()` from `test/worker/calendar-support.ts`. `scripts/fake-google.ts` puts it behind a node server, which listens on port 5199 unless `BACKROOM_PORT_OFFSET` moves it.
- Tests read `/_state` and POST `/_reset`. POST `/_fail` with `{ status, method?, path?, times?, forMs?, reason?, retryAfter? }` makes matching Google requests fail, and `/_recover` stops it. `/_revoke` withdraws every grant, `/_expire` ends every access token, `/_delete-calendar` removes a calendar, and `/_configure` sets `declinedScopes` or `refusedAddresses`.
- The Worker reaches it through the `GOOGLE_API_BASE` variable, which replaces every Google host. It is empty in `wrangler.jsonc`, so a deployment uses the real Google. The Worker honours it only for `127.0.0.1` or `localhost` and logs an error for any other host, because sign-in trusts whatever that host answers. `npm run dev` starts the fake when `.dev.vars` points at it.
- Its sign-in page lists the demo people and takes any other email. No sign-in shortcut exists in the Worker.

## Add tests

- Worker tests go in `test/worker/`. Command checks go in `test/commands/` and use `scripts/lib/run.ts`.
- Tests of code under `src/app/` that needs no browser, such as `markdown.ts`, go in `test/app/`. They run in Node and may use `react-dom/server`, which the Workers runtime cannot load.
- In a Worker test, use `test/worker/support.ts`: `migrate()`, `seedBusiness()`, `addPerson(email, role)`, `cookieFor(role)` and `call(path, { method, body, cookie })`. `call` sends the app's own `Origin`.
- Browser tests go in `e2e/b<n>-<slug>.spec.ts`. Import `test`, `expect` and `shellReady` from `e2e/support/test.ts`.
- A browser test fails on any console error unless `allowedConsoleErrors` is set.
- Both projects, `laptop` and `phone`, run every spec. Skip one with `({ isMobile }) => ...`.
- The browser test server is the built app on port 4317 (plus `BACKROOM_PORT_OFFSET`) with a fresh `.wrangler/e2e` database seeded with the demo fixture. All tests share that database and run with one worker, so each test creates what it needs and does not depend on another test's leftovers.
- Every browser test starts signed in as the demo owner. Change that with `test.use({ viewer: 'staff' })`, or `test.use({ viewer: null })` to start signed out.
- `signInAs(page, role)` and `signInAsEmail(page, email)` from `e2e/support/test.ts` sign in through the real flow and the fake Google. `signOut(page)` uses the account sheet.
- A file that changes shared data sets `test.use({ startFrom: 'demo' })`, which rebuilds the database before each test, and calls `resetDatabase('demo')` in `afterAll`. `startFrom: 'empty'` is a deployment nobody has set up.
- `sql(statement)` reads or writes the test database directly, for a check the page cannot show.
- `completeWizard(page, answers)` in `e2e/support/wizard.ts` walks the setup wizard.
- A test that expects a refused request sets `allowedConsoleErrors`, because the browser logs every 4xx.
- `contrastFailures(page)` in `e2e/support/contrast.ts` checks text contrast.
- `REVIEW_SHOTS=1 npm run e2e -- <spec>` writes review screenshots to `docs/review/`.

## Add a perf probe

- Add `scripts/perf/<name>.ts` that exports a `Probe`, and list it in `scripts/perf.ts`.
- A probe that needs a signed-in session gets one with `signIn(app, googleBase, email)` from `scripts/lib/sign-in.ts`.
- To measure CPU and not waiting, read `descendantCpuMs(server.pid, 'workerd')` from `scripts/lib/process-cpu.ts` before and after a batch of requests.

## Local state

- `BACKROOM_STATE_DIR` or `--persist-to` points dev, preview, migrate and seed at another local D1.

## Run checks from several worktrees

- Set `BACKROOM_PORT_OFFSET` to a whole number, such as `20`, to move every fixed local port by that much. It is 0 when unset. Give each worktree a different offset, at least 10 apart, and run `BACKROOM_PORT_OFFSET=20 npm run e2e`.
- `scripts/lib/ports.ts` is the only file that reads it and the only place with a port literal. It covers the e2e app (4317) and fake Google (5199), the perf probes (4327, 4328, 4329, 4330, 4331, 4332, 4333, 4334, 4335, 4336, 4338, 4339), the fresh-clone check (4337), the dev server (5173) and the Worker inspector (9229). Add a new fixed port there.
- State lives in `.wrangler/` and `dist/` inside each checkout, so worktrees do not share it.
- `npm run dev` starts the fake Google at the port in `.dev.vars`, which is per checkout. `npm run dev-vars` writes the port for the offset in force when it first makes the file; after changing the offset, edit `GOOGLE_API_BASE` there yourself.

## Shift log

- A business defines its own fields in `log_field`. No field name lives in code; the demo's fields are in `scripts/fixtures/demo.ts`.
- The kinds are one registry, `LOG_KINDS` in `src/shared/log.ts`: number, text, yes or no, and times. Each kind names its label, whether it takes a lowest and highest value, and the Zod schema its values pass. `parseLogValue(field, raw)` is the one check, used by the Worker on every save and by the page before it sends. Add a kind there and nowhere else.
- Every write to `log_field` goes through `src/worker/log/fields.ts`, and every write to `log_entry` through `src/worker/log/entries.ts`.
- A field's kind is fixed when it is added: the update schema has no kind. A field is archived, never deleted. So every entry keeps a field that can read it, and shows under the field's current name. A narrower range or a new required flag applies to writes from then on and leaves recorded values as they were.
- An entry is one person's value for one field on the day they worked at one location, keyed by `log_entry_key_idx` (field, date, person, location). A value is JSON; times are UTC instants, sorted and unique.
- Who may write is `mayWorkOn` through `mayWork` in `src/worker/tasks/outcome.ts`, the same rule as ticking a checklist, plus `canEditLogOf` in `src/shared/domain.ts`: your own log, or anyone's for a manager. The read and every write take the actor from `actingPerson(c)`, so on a shared device a manager has staff rights.
- `GET /api/log/today` only reads. It shows the day `workingDate` in `src/shared/domain.ts` picks, the same day the tasks card shows. On a shared device it is the acting person's log at the device's location only.
- A save (`PUT /api/log/entries`) sends the whole value and writes nothing when it is unchanged. It refuses a times field: times change one moment at a time, so a list read earlier can never undo a later change. A tap is `POST /api/log/stamps` with the moment, which must fall on the entry's day or the night after it (a closing shift runs past midnight). The list's cap is checked in the same statement that adds the moment. and taking one off is `DELETE /api/log/stamps` with the moment. Each statement merges the change into the stored list, so changes that arrive together all land, a retried one lands once, and taking off a moment that is not there writes nothing. Taking off the last moment clears the entry, or is refused on a required field.
- On Today, what the person asked for and the Worker has not accepted is kept in `src/app/pages/Log/entrySync.ts`: per entry, an ordered list of operations (set a value, add a moment, take one off), sent one at a time. An operation leaves the list only when the Worker accepts or refuses it, so a field shows as saved only when its list is empty. The list lives as long as the page: leaving Today keeps it, a reload loses it.
- A number field's trend is `GET /api/log/trend`: daily totals over at most 366 days, read through `log_entry_key_idx`.
- On the client, `src/app/pages/Log/data.ts` has the queries and changes. Today's card is `ShiftLog` in `src/app/pages/Today/ShiftLog.tsx`; the manager's day view adds `DayLog`; the field editor is `LogFieldsCard` in `src/app/pages/Settings/LogFields.tsx`, shown in Settings and on the Shift log page at `/log/fields`.

## Shared devices

- A request comes from a principal: a person on their own session, or a shared store device. The guard puts it on `c.var.principal`. `c.var.viewer` is set only for a person, so a route that a device may call reads `principal` and handles both kinds.
- A device is refused every route that does not name it, so a new route is refused on devices unless its `allow` says otherwise. `allow({ role: 'staff', module, device: 'read' })` lets a device read the route. `device: 'act'` lets it through only while a person's PIN entry lasts; a request that changes something extends that entry, and a read never does, so a page refreshing on its own cannot keep someone's name in use. `allow({ deviceOnly: true, module: 'shared_devices' })` is for the few routes only a device calls. `deviceRefusal` in `src/worker/auth/guard.ts` is the one place that decides.
- Every request from a device that changes something names, in `ACTING_HEADER`, the person the page believes is acting. The guard refuses one that names nobody with 400 `acting_required`, and one that names anyone but the person acting now, or names someone when nobody is, with 409 `acting_changed`. The header never chooses who a change is recorded under: that comes only from the device's row. Only routes declared `nobodys: true`, entering a PIN and ending a turn, need no header. A device route added later is covered without anyone remembering, and `test/worker/device.test.ts` sends every device route that changes something with no header, with the wrong person and with the right one.
- A turn lasts `PIN_IDLE_SECONDS` (60) after the person's last action and never longer than `TURN_MAX_MINUTES` (20) after their PIN, however busy they keep it. `unlockDevice` stores the end as `device.acting_turn_ends`; `keepActing` never extends `acting_until` past it, and `deviceStatement` treats a row past either time, or with no end, as nobody acting.
- Of the shift log, a device reaches only the acting person's entry routes (`GET /api/log/today`, `PUT /api/log/entries`, `POST` and `DELETE /api/log/stamps`). The field, day and trend routes and every trades route are refused: a trade is a personal decision made on one's own phone.
- `GET /api/pulse` answers a device with the bootstrap version only: every count belongs to one person.
- `test/worker/device.test.ts` lists every route a device may call and tries every route as a device. Adding `device` to a route means adding it to that list, which is an access decision: a device is usable by whoever is at the counter, and must never reach manager or owner functions, settings, people, anyone's hours or exports.
- A route a device reads limits itself to the device's location, as `/api/workplace`, `/api/schedule/week` and `/api/tasks/today` do.
- `actingPerson(c)` gives the person an action is recorded under, with the device beside them. Pass it to `audit(...)`, which writes both. On a device its `role` is `DEVICE_ROLE` (staff), whatever the person's own role, so a manager's or owner's PIN never widens what the device may do. Every per-record rule (who may tick this item, complete this task, write this log entry) takes the actor from `actingPerson(c)`, never from `c.var.viewer` or `principal.device.acting`, and a function that applies one takes an `Actor`. A route flagged for devices has no `c.var.viewer` in its type, which keeps this honest. `mayWork` also refuses a device anything at another location.
- A browser is a shared device or someone's own, never both. `readSession` ends a personal session it finds beside a device cookie, live or dead, and clears a dead device cookie, so a revoked or expired device lands on the signed-out page. The sign-in routes refuse a browser holding a device cookie (`/sign-in?error=shared_device`).
- A device lists, and takes a PIN from, only active people with a PIN and a published shift at its location today or yesterday, whatever their role. The same filter (`mayUseDevice` in `src/worker/auth/device.ts`) runs at unlock.
- Two people may hold the same PIN: a device asks for a name first. Setting a PIN never compares it with anyone else's, so it reveals nothing about theirs. A person may set their PIN five times in any hour (`PIN_SETS_PER_HOUR`), counted from their own `person.pin_set` audit records inside the update.
- PIN tries are counted, compared and locked out in one batch in `unlockDevice`. A person's count is wrong PINs since their last right one: five lock that name for 15 minutes on every device. A device's count is wrong PINs for anyone within 15 minutes of the first: ten lock the device for 15 minutes. A right PIN clears only that person's own count, never the device's. Lockouts and successful unlocks are audited in the same batch.
- On the client, `useSession()` returns `device` on a shared device and a staff viewer with no person id. A page hides what belongs to one person, such as their own shifts, when `device` is set.
- A change a person makes takes its owner from `claimChange()` in `src/app/lib/pinGate.ts` at the moment they make it: the acting person, after asking for a PIN if nobody is acting. The owner travels with the change and goes to `api()` as `actingAs`, every time it is sent, so a retry still names the person who made it and the Worker refuses it once someone else is acting. On a device `api()` throws for a change with no `actingAs`; pass `actingAs: null` only for a change that is no person's, such as entering a PIN.
- No answer from the Worker opens the PIN prompt. It opens only from something a person just did: `claimChange()` at a tap, the shift log's Enter your PIN button, or a tick's own first send that finds the Worker already ended the turn. A retry never asks.
- Anything a page keeps for a person until the Worker accepts it registers with `keepsChangesFor` in `src/app/lib/pinGate.ts`. When that person's turn ends, each store drops their changes and says how many, and the device bar shows one combined count. The tick queue in `src/app/pages/Today/tickQueue.ts` and the shift log's record in `src/app/pages/Log/data.ts` do this; the log's cache is keyed by person. Done asks first when anything is unsaved, with the same count. Typing that saves nothing yet calls `stillActing()`, which tells `POST /api/device/active` at most every 15 seconds.
- In browser tests, `e2e/support/devices.ts` has `enrolThisBrowser`, `setPinAs`, `enterPin`, `pinDialog` and `PINS`.

## Google Calendar sync

- `src/worker/calendar/outbox.ts` owns the sync. A change that may alter someone's calendar adds an outbox statement to its own batch: `commit` in `shifts.ts` adds `queueShiftIfChanged` or `queueWeekIfChanged` after each audit record, and the people routes add `queuePersonIfChanged`. A new path that changes a shift goes through `shifts.ts` and needs nothing more. A new path that changes a person's email, name or state adds `queuePersonIfChanged` straight after its write.
- Each statement is `INSERT ... WHERE changes() > 0`, so it reads the statement just before it. Keep it straight after the write or its audit record, and do not put a statement that relies on `changes()` straight after it. Whether the week is published is read inside the statement, never from a value read before the batch.
- A row is one person or shift, `(kind, subject_id)`, and says only "look again". Another change bumps `generation`. `drainOutbox(env, { now, calls })` makes Google match the schedule as it is when it runs, so a row sent twice or by two runs ends the same. It is the cron job `send calendar changes to Google`, with at most `RUN_CALLS` (15) Google calls a tick. A tick with nothing due reads once and writes nothing. Nothing sends from a request, which keeps every save inside the free plan's CPU.
- Nothing is queued while no account is connected. Connecting and Resync queue everyone with `queueEverything`. The module switched off pauses sending; the rows wait, one per subject at most. The status read and Disconnect declare no module, so an owner who switched it off still sees a connected account in Settings and can give Google its token back.
- Only a person's own row makes or deletes their calendar. A shift that finds its calendar gone queues the person and waits with its own backoff, or until the calendar is made. Every failure counts an attempt and stores a reason in `last_error`; after `MAX_ATTEMPTS` the row gets `failed_at` and waits for the owner. A settings write that changes what every event shows queues the shifts it affects before the write, in the same batch (`queueBusinessChange`, `queueLocationChange`).
- The event id is `eventIdFor(shiftId, calendarId)`, both ids' bytes in hex joined by `v`. `calendar_event` records where an event may exist before it is sent, so a crash leaves nothing unknown.
- Tokens are sealed with `seal` and `unseal` from `src/worker/calendar/crypto.ts`. Never log one, put one in an audit record or send one to the browser.
- In Worker tests, `useFakeGoogle()` replaces `fetch`, `connectDirectly(fake)` connects without the browser and `settle()` runs the outbox until it is empty. In browser tests, the fake runs beside the app; see `e2e/b6-calendar.spec.ts` for connecting through its consent page.

## Import schedule history

- The importer understands one standard file: one row per shift with a date, a person, a start, an end and an optional location and note. `importRowSchema` in `src/shared/importFormat.ts` is that format. Nothing in `src/` knows any particular spreadsheet; a sheet in another shape is turned into the standard file outside the app, as `scripts/examples/sheet-to-csv.ts` does for one layout.
- Its request schema, `importChunkSchema`, lives there too and not in `src/shared/schemas.ts`: every page loads `schemas.ts`, and the importer's code belongs only in the Settings chunk.
- `src/shared/importFormat.ts` is also the one reader: `parseCsv`, `autoMapping`, `readDate`, `readTimes` and `readRow`. The page and the Worker share it. The rule for a time with no am or pm is `readTimes` and its sentence is `morningRule`; change both together and the table in `docs/import.md`.
- The page reads the file and sends its rows as written, `IMPORT_CHUNK_ROWS` (40) at a time, with the mapping, the options and the owner's choices. Every part is one request to `POST /api/import/preview` or `POST /api/import/commit`, and the Worker reads each row again. A part binds JSON, not one value per row, so it stays under D1's 100 bound values.
- `planImport` in `src/worker/import/schedule.ts` is the one plan, for the preview and the import alike. `matchValue` in `src/worker/import/people.ts` matches names and locations: the owner's choice, then exact, then ignoring case and spaces, then email. It never creates a person.
- `importShifts` in `src/worker/schedule/shifts.ts` is the only write. Its insert skips a row whose person, date and start are already stored, so a repeat adds nothing. A week with no row is made published when it is over and draft otherwise; an existing week keeps its state. Its calendar statement, `queueImportedShifts`, queues only shifts from today on in a published week.
- Import routes are the owner's, behind the `schedule` module, and refused on a shared device; `test/worker/device.test.ts` lists them.

## Set up and check a deployment

- `npm run setup` (`scripts/setup.ts`) sets up a new deployment from a clone; `--dry-run` lists its steps without running any. Everything it does to the outside world goes through `SetupWorld`, so `test/commands/setup-script.test.ts` runs it against `test/commands/fake-cloudflare.ts`, one stand-in account that answers Wrangler's commands, binds Workers the way `wrangler deploy` does, and answers a request the way the Worker's guard does. It never replaces a secret that is set. It reads all it needs before its first write. The copy's name reaches the Worker through `--name` on Wrangler's command line and `BACKROOM_NAME` in the build (`vite.config.ts`), never a tracked file; the D1 commands get the built configuration with `--config`, because they do not follow the build's redirect.
- **No script asks for, or guesses, a database.** `resolveCopy` in `scripts/lib/copy.ts` is the only place that decides which database a copy uses and whether it is the copy's own; setup, deploy and rehearse all call it, and it only reads. Do not add a prompt, a flag, an environment variable or a default that names a database. A Worker with no deployment or no `DB` binding is a copy that has not run (`born`) and is held to the new copy's rule. `targetCopy` is the one place the copy's name is settled, and it obeys `WRANGLER_CI_OVERRIDE_NAME` as Wrangler does. Only `scripts/deploy.ts` passes `workersBuild`, the one case where a refused read is skipped instead of stopping; do not pass it from anything a person runs. `--database` exists only for a Worker whose live binding cannot be read, and must stay checked against the binding and the `database_owner` mark. The build is told what was found through `buildEnv` (`BACKROOM_NAME`, `BACKROOM_DATABASE`, `BACKROOM_DATABASE_ID`), and `copyBindings` drops any `database_id` from `wrangler.jsonc` in a build for a named copy, so a fork's id never leaks into another copy.
- A script that changes a database calls `markDatabase` after migrating and before deploying. `--new-session-key` is the only code that overwrites a fingerprint: keep its checks (live binding, mark, both names typed) ahead of its first write and its write-back in the `finally`.
- `npm run deploy` (`scripts/deploy.ts`) prints the Worker and the database first. The Worker comes from `--name`, `BACKROOM_NAME` or `wrangler.jsonc`. The names of the copies setup deployed are kept in `.wrangler/backroom-copies.json` (`scripts/lib/copies.ts`), only so deploy can ask which.
- Every API request and every cron tick first asks `ownsDatabase` (`src/worker/deployment.ts`) whether the database's fingerprint is this Worker's. Keep it first in `api.ts` and in `runCronJobs`. Worker tests get the claim for free from their first request; a test that changes `SESSION_KEY` must expect 409 `database_claimed`. A Worker whose `SESSION_KEY` or `TOKEN_KEY` fails `configurationProblem` (`src/shared/keys.ts`) gets 503 `not_configured` before anything is read.
- `npm run rehearse` (`scripts/rehearse.ts`) checks a deployed Worker and reads CPU time from `wrangler tail`. It only reads unless given `--writes`, which it refuses unless the business name contains "Rehearsal"; its cleanup reads the rehearsal shifts back from the deployment rather than remembering them. It tails the Worker named in a `workers.dev` address or by `--worker`, and takes a session from `BACKROOM_SESSION`.
- The Deploy to Cloudflare button's repository address lives only in `README.md`. `npm run deploy-button -- <url>` changes it.
- A new secret goes in `wrangler.jsonc` under `secrets.required`, in `package.json` under `cloudflare.bindings` with a plain description, in `.dev.vars.example` **with no value**, in `BACKROOM_SECRETS` in `scripts/lib/copy.ts` and in `SECRETS` in `scripts/setup.ts`.
- No key that a Worker would accept is ever written in the repository. `.dev.vars.example` has names only (`test/commands/dev-vars.test.ts` checks it). `npm run dev-vars` (`scripts/dev-vars.ts`, also `predev`) makes `.dev.vars` with random keys; `localSecrets` (`scripts/lib/local-server.ts`) takes this checkout's random keys from `.wrangler/local-keys.json`. A test that needs a key makes one (`crypto.randomUUID()` twice); it does not write one down. If an example value is ever printed again, add it to `PUBLIC_KEYS` in `src/shared/keys.ts`.
