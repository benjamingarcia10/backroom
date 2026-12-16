# Architecture

This page explains the design the build plan assumes. The plan in [plan.md](plan.md) says what to build in what order.

## Shape

- One Cloudflare Worker serves a single-page app and a JSON API under `/api`. Static assets use `not_found_handling` set to `single-page-application` and `run_worker_first` for `/api/*`.
- One D1 database holds all data. Migrations live in `migrations/` and run in the `deploy` script with `wrangler d1 migrations apply DB --remote`.
- One Cron Trigger runs every minute. Every tick sends calendar changes, so they reach Google within a minute or two. Every fifth minute, by the scheduled time, it also creates the day's checklist runs, ends lapsed trades and deletes expired sessions.
- TypeScript throughout. The API uses Hono and validates every request body with Zod at the route. The client is React with Vite. Drizzle maps the tables.
- Tests use Vitest with the Workers pool, so they run against a real local D1. Browser checks use Playwright.

## Nothing store-specific in code

Every value that differs between businesses is a row. The setup wizard writes those rows. The code holds only defaults that the wizard offers.

| Setting | Table |
| --- | --- |
| Name, time zone, week start, pay period, enabled modules | `business` |
| Places of work and their opening hours | `location`, `location_hours` |
| Named shifts such as an opening shift | `shift_template` |
| Checklist content | `checklist_template`, `checklist_item` |
| Fields staff fill in during a shift | `log_field` |
| Dates with special hours or a closure | `special_day` |

## Data model

Dates are ISO strings in the business time zone. Times of day are minutes from midnight. A shift that ends after midnight has an end below its start.

- `person` has an email, a display name, a role (owner, manager or staff), a state (invited, active or removed) and an optional PIN hash.
- `schedule_week` belongs to a location and a week start date. Its state is draft or published. Its id is derived from the two, and a week with no row is an empty draft.
- `shift` belongs to a schedule week and a person. It has a date, a start, an end, a note and a version. The date is the day the shift starts on. The version goes up with every change, and a save that names an old version is refused. Hours are calculated from start and end and are never stored.
- `availability_rule` gives a person's availability for a weekday: unavailable, or available within a time window. A weekday with no row is available all day.
- `time_off` has a person, a range of whole days, a state (requested, approved, declined or cancelled) and who answered it with what note. Only approved time off conflicts with a shift.
- `trade` points at a shift. Its state is offered, accepted, approved, declined, cancelled or expired.
- `task` belongs to a date and optionally to a shift. `recurring_task` creates tasks by weekday.
- `checklist_run` is one day's copy of a template. `checklist_run_item` records who ticked it and when.
- `log_entry` holds one value for one `log_field` on one shift.
- `announcement` and `announcement_ack` record posts and who has read them.
- `handbook_page` holds a title, a position and Markdown.
- `calendar_link` maps a person to a Google calendar id and its sharing state.
- `sync_outbox` holds one row per pending calendar change.
- `audit_event` records who changed what.

State machines live in one module each. A route asks the module for a transition and never sets a state column directly.

## Sign-in

- Google sign-in with the `openid` and `email` scopes. The Worker exchanges the code at Google's token endpoint and reads the email from the returned ID token.
- A session is a random id in an HTTP-only cookie and a row in `session`. It lasts 30 days and a session used in its second half gets 30 more, but never past 90 days after sign-in.
- Every cookie the Worker sets is Secure and named with the `__Host-` prefix, so no other subdomain can set it, over plain http too. Only a loopback host, where local development and the tests run, gets plain names. `appCookie` in `src/worker/auth/cookies.ts` decides for every cookie.
- The `OWNER_EMAIL` secret names the one account that may run the setup wizard. This stops a stranger from claiming a fresh deployment.
- Only people with an active or invited `person` row can sign in.
- A person's first sign-in records their Google account's `sub` in `person.google_sub`. Another account that later holds the same address is refused with `other_account`. Inviting a removed person again clears it, so a reassigned address can be bound afresh.
- Shared-device mode signs a tablet in as the location. Each person then enters a PIN before an action is recorded under their name.

## The pulse

- Every open page asks `GET /api/pulse` every 30 seconds while it is visible, and once when it becomes visible or the window regains focus. A hidden tab asks nothing.
- The answer carries the viewer's navigation counts (unread posts, trades they can take or approve, time off they may answer, calendar sync that needs the owner) and a version of what bootstrap returns. The Worker works each count out for the viewer, with the rules the pages use, in one D1 batch of small indexed reads that writes nothing. A shared device gets the version only.
- A version that differs from the one the page booted with makes the page read bootstrap again, so a module switched off, a renamed business or a changed role reaches every open page. A request refused with `module_off` does the same at once, and a person on a section that went away is moved to Today.
- A count that changes refreshes the queries of that count's page, so an open page shows other people's changes. A manager's feed also follows a reads mark, the newest read's row id, so read counts move without a refresh.
- One request per open page per interval, in place of one poll per badge. `npm run perf -- pulse` measures its CPU.

## Google Calendar sync

- The business's Google account connects once, with the `calendar.app.created` and `calendar.acls` scopes, plus `openid email` to name the account on the settings page. The first lets the app create calendars and manage events on them, and nothing else. The second lets it share them.
- The refresh token, and the cached access token, are sealed with AES-GCM under a key derived from the `TOKEN_KEY` secret with HKDF and a label of their own, with a fresh nonce for every write.
- The app creates one calendar per person and shares it with the person's email as a reader.
- Every shift change writes a `sync_outbox` row in the same batch, only when the change took effect and only while an account is connected. Publishing a week queues its shifts with one statement. A cron step makes Google match the schedule for each queued person or shift.
- The Google event id is derived from the shift id and the calendar id, so a retried insert cannot create a second event and a shift moved to another calendar never reuses an id.
- A failed call stays in the outbox with a retry time and its reason. The cron trigger sends it again. A failure that waiting can heal (Google down, a network error, a rate limit, a refresh that failed for a transient reason) never stops the row: it backs off to an hour and keeps trying, and the account is paused until that time so the ticks in between read once. A refusal waiting cannot fix stops the row after ten attempts and the settings page shows why; a new change, a reconnect or Resync starts it again. A shift whose person has no calendar yet waits on that calendar instead of being claimed every tick. A rate limit stops the run; a refused token asks the owner to reconnect and keeps every row.
- One tick makes at most 15 Google calls and four D1 round trips for the calendar, and one D1 read when nothing is due. With the other jobs on a fifth minute the busiest tick uses 25 of the 50 subrequests the free plan allows.
- A business name or time zone change, and a location name or address change, queue the affected published shifts from today on in the same batch as the settings write.
- Sync is one-way. The calendars are read-only for staff.

**Google Cloud setup per business.** Each business creates its own OAuth client, as [google-setup.md](google-setup.md) describes. The app must be set to "In production" in the Google consent screen settings. In "Testing" status Google expires the refresh token after seven days. An unverified app shows a warning screen once at connect time, which the owner clicks through. Google caps unverified apps at 100 users, which is far above a small business.

## Deployment

- The README carries a "Deploy to Cloudflare" button. Cloudflare clones the repo into the deployer's GitHub account, creates the D1 database and runs the `deploy` script.
- The button needs a public GitHub repository. No business data may ever be committed.
- Secrets are listed by name, with no values, in `.dev.vars.example`, with descriptions in `package.json` under `cloudflare.bindings`. They are `OWNER_EMAIL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SESSION_KEY` and `TOKEN_KEY`.
- `npm run setup` is the scripted path for people who prefer a terminal. It creates the database, sets the secrets and deploys.

## Free plan limits that shape the code

- 10 ms of CPU per invocation. Password-style hashing for PINs must fit, so PIN checks use a low-cost keyed hash with a lockout after five failures.
- 50 subrequests per invocation, which bounds a sync batch.
- D1 allows 5 million rows read and 100,000 rows written per day, which is far above this workload.

## User interface

- One responsive app. A laptop gets a sidebar and a week grid. A phone gets a bottom tab bar and a day list.
- The app installs to a phone home screen through a web manifest.
- Builders load the `ui-ux-pro-max`, `apple-design` and `modern-web-guidance` skills before any page work, and the `mobile-native` skill before phone layouts.
