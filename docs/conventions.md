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
- Refuse with `refuse(c, status, code, message, fields?)` from `src/worker/app.ts`. Every error body has that one shape.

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
- `spanMinutes` is a shift's length on the clock. `elapsedMinutes` is the time that really passes, which differs on a daylight saving night.
- Show values with `formatDate`, `formatDateRange`, `formatTime`, `formatTimeRange`, `formatInstant`, `formatDuration` and `weekdayName`.
- A time input holds `HH:MM`. Convert with `parseTimeInput` and `toTimeInput`.
- `src/shared/payPeriod.ts` has `payPeriodContaining(date, business)`.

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
- Each returns an `Outcome`: the value, or a `Refusal` with a status, a code and a message. The route passes a refusal to `refuse`. The codes are `stale`, `closed`, `overlap`, `published`, `not_empty` and `nothing_to_copy`. Add a new conflict check, such as approved time off, beside the closure and overlap checks in `createShift` and `updateShift`.
- A shift has a `version`. An edit sends back the version it read, and a save that names an old one answers 409 `stale`. A statement that names the version or state it expects may change nothing, so follow it with `auditIfChanged` from `src/worker/audit.ts`, or set `conditional: true` on the write in `commit`. Any statement placed after it can guard itself the same way, with `WHERE changes() > 0`.
- Read the schedule with `src/worker/schedule/read.ts`. `loadWeek` answers one location's week in one round trip. `publishedShifts({ from, to, personId })` answers the shifts staff can see, at every location, and is the source for hours.
- Hours are never stored. `shiftMinutes(shift, timeZone)` in `src/shared/schedule.ts` is the one function for the minutes a shift is worth, with `minutesByPerson`, `minutesByDay` and `totalMinutes` beside it. Worker code imports them from `src/worker/schedule/hours.ts`. The same file in `src/shared` has `shiftsOverlap`, `specialDayFor` and `isClosure`.
- A week's id is `weekIdOf(locationId, weekStart)`. A week with no row is an empty draft, so a query must not assume the row exists. A week changes state only through `nextWeekState` in `src/worker/schedule/week.ts`.
- On the client, `src/app/pages/Schedule/data.ts` has the queries and changes: `useWeek`, `useMyShifts`, `useWorkplace` and `useWeekMutations`. The changes show at once, are undone when the Worker refuses, and reach the Worker one at a time. Call them with `mutateAsync`, so a refusal reaches its `catch` even after the component that asked has gone.
- `WeekGrid`, `DayList`, `ShiftEditor` and `MyShifts` live in the same folder. `shiftLabel` in `labels.ts` is the sentence a screen reader hears for a shift: person, day, times, hours. Use it wherever a shift is shown.
- `useMediaQuery(LAPTOP)` from `src/app/lib/useMediaQuery.ts` picks between a laptop layout and a phone layout when the two are different components. Use CSS when one component only needs restyling.
- `formatTimeRangeShort` in `src/shared/time.ts` writes `9 AM – 1:30 PM` for a tight space. Keep the full times in the accessible name.
- In browser tests, `e2e/support/schedule.ts` has `seedWeek`, `openWeek`, `startShift`, `gridCell`, `shift` and `total`, and a `WEEK` far from the demo's own weeks.
- A fixture's `schedule` places weeks relative to the day it is seeded, so the demo always has a current week.

## Scheduled jobs

- `src/worker/cron.ts` holds the list of jobs. Each is `{ name, run(env, scheduledTime) }`, and every job runs on each five-minute tick. Add one entry to schedule a job.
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
- `GET /api/tasks/today` gives staff yesterday instead of today while their shift dated yesterday is still open by `shiftDayOpen`, so a closing shift past midnight can finish its checklist. The response's `date` then differs from `today`, and Today says so.
- When a shift moves to another day, `updateShift` moves its open tasks with it in the same batch. Done tasks keep the day they were done on. A task follows its shift's person through the join, so reassigning a shift needs no task write. Removing a shift leaves its tasks on the day as whole-day tasks.
- Ticking and completing send `{ done }`, a state and not a toggle, so a retry is harmless. Each writes its audit record only when the row changed.
- Inside a D1 batch, rows come back keyed by column name, so two joined columns with one name overwrite each other. Give each selected column its own name, as `tasksQuery` does.
- On the client, `src/app/pages/Today/data.ts` has `useToday`, `useDay`, `useTicks` and the changes. A tick goes through `saveTick` in `tickQueue.ts`: it shows at once, is marked failed on the row when the connection drops, and is sent again when the browser is back online. `TickRow` is the row to use for anything someone ticks off.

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
- `/dev/ui` shows every shared component. Add new shared components to it.
- A list of rows goes in `<Card flush>` with `<List>` and `<ListRow>`. An on or off setting is a `<Switch>`.

## Add a migration

- Add `migrations/000N_<name>.sql` and mirror it in `src/worker/db/schema.ts`.
- Tests apply every migration through `env.TEST_MIGRATIONS`. Storage is isolated per test file, not per test.

## Add seed data

- Extend `Fixture` in `scripts/fixtures/types.ts`, add data to `scripts/fixtures/demo.ts`, and append upserts in `statements()` in `scripts/seed.ts`.
- Use fixed ids, upserts only, and `example.com` emails. Never use a real person or business.

## Extend the fake Google server

- Add state to `State` and one entry to `routes` in `scripts/fake-google.ts`. It listens on port 5199 unless `BACKROOM_PORT_OFFSET` moves it.
- Tests read `/_state` and POST `/_reset`.
- The Worker reaches it through the `GOOGLE_API_BASE` variable, which replaces every Google host. It is empty in `wrangler.jsonc`, so a deployment uses the real Google. The Worker honours it only for `127.0.0.1` or `localhost` and logs an error for any other host, because sign-in trusts whatever that host answers. `npm run dev` starts the fake when `.dev.vars` points at it.
- Its sign-in page lists the demo people and takes any other email. No sign-in shortcut exists in the Worker.

## Add tests

- Worker tests go in `test/worker/`. Command checks go in `test/commands/` and use `scripts/lib/run.ts`.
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
- `scripts/lib/ports.ts` is the only file that reads it and the only place with a port literal. It covers the e2e app (4317) and fake Google (5199), the perf probes (4327, 4328, 4329, 4330), the fresh-clone check (4337), the dev server (5173) and the Worker inspector (9229). Add a new fixed port there.
- State lives in `.wrangler/` and `dist/` inside each checkout, so worktrees do not share it.
- `npm run dev` starts the fake Google at the port in `.dev.vars`, which is per checkout. With an offset, edit `GOOGLE_API_BASE` there yourself.
