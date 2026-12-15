# Handoff

This is the operator's list for Backroom, in the order to work through it: what you need, then deploying, Google, the first run, importing history, a walk through every feature, the decisions made on your behalf, the known limits, and what only a real device or a real Google account can confirm.

Every item carries one of three marks:

- *Verified locally.* Proven on the build machine by a test or a measurement. It still holds after you deploy unless the item says otherwise.
- *Unverified until deployed.* Built and checked as far as a local copy allows. Only a real Cloudflare account, a real Google account or real hardware settles it.
- *Needs your decision.* A choice the build made for you. It works as it is; each says what you could ask for instead, and section 7 says where each is changed.

The phase each item came from is given as B1 to B12. Nothing was deployed during the build, and no Cloudflare or Google account was used. Earlier items that say "B12 measures" or "B12 proves" refer to checks B12 built and you run: `npm run rehearse` and the first real deployment.

## 1. What you need before you start

- *Needs your decision.* (B12) **A Cloudflare account** on the free Workers plan, one per business. Sign up at dash.cloudflare.com.
- *Needs your decision.* (B12) **A public GitHub repository of Backroom**, for the Deploy to Cloudflare button. The button copies it into each business's own GitHub account. No business data is ever committed to it. Someone setting up with `npm run setup` needs only a clone.
- *Needs your decision.* (B12) **A Google account for the business owner** and **a Google Cloud project** with a sign-in client, made once per business. [google-setup.md](google-setup.md) is the guide.
- *Needs your decision.* (B12) **For the terminal way: Node.js 24 or newer and Git.**
- *Needs your decision.* (B12) **Devices to test on:** a laptop, a phone (ideally one iPhone and one Android), and the tablet the shop will keep at the counter.

## 2. Deploy

[deploy.md](deploy.md) is the step-by-step guide for both ways. In short:

- *Unverified until deployed.* (B1, B12) **Point the button at your repository.** `README.md` points the Deploy to Cloudflare button at `https://github.com/OWNER/backroom`, and the button needs a public repository. Once yours exists, run `npm run deploy-button -- https://github.com/<you>/backroom` and commit `README.md`; do not edit the address by hand. The README holds the only copy of the address. *Verified locally* for the rewrite (a test checks it); the button itself is unproven until pressed.
- *Unverified until deployed.* (B12) **The button.** It should create the D1 database from `wrangler.jsonc` (which names the database and leaves out its id on purpose), prompt for the five secrets with the plain descriptions in `package.json` under `cloudflare.bindings`, run the repository's `deploy` script (build, apply every migration, deploy), register the once-a-minute cron from `wrangler.jsonc`, and serve the pages. Locally, `wrangler deploy --dry-run` packages the Worker with the `DB` binding, the assets and the config that holds the cron, and Wrangler's own source, read during B12, shows `wrangler deploy` connects to an existing database by its name. Whether the button page shows every secret, runs migrations before the first deploy and registers the cron is known only after a first real run. Record anything it asks that [deploy.md](deploy.md) does not mention. The setup page lets the person name the Worker and the database. `wrangler.jsonc` names the database `backroom` as the default the button needs; a second copy from the button on the same account must be given another database name on that page, because Wrangler connects to an existing database of the same name rather than making a new one, with no prompt (verified in Wrangler 4.173.1's source, not tried). Backroom then stops that second copy twice over: its build stops before migrating because the database is marked for the first copy, and a Worker that reaches the database anyway is refused (items below). The button page itself is unproven. Its form reads the secret names from `.dev.vars.example`, where every value is empty, so it has nothing to pre-fill; a copy given a short or example key serves nothing.
- *Unverified until deployed.* (B12) **`npm run setup`.** It takes a name (`--name`, or a prompt that defaults to `backroom`), checked against Cloudflare's rule for Worker names. The name goes on Wrangler's command line and into the build in `dist/`; no tracked file changes. **It never asks which database to use** (next item). It reads before it writes: it checks Node.js, the packages and the Cloudflare sign-in, prints the account and asks to go on, finds the copy and its database, and stops having changed nothing if any answer is missing. It makes `SESSION_KEY` or `TOKEN_KEY` only when Cloudflare said the Worker does not exist or listed its secrets without that key, so a key that is set is never replaced. It asks before updating a copy that exists and refuses a Worker of that name that has none of Backroom's secrets. Then it builds, makes the database only for a new copy with none of its name, applies migrations, marks the database with the copy's name, and deploys with `wrangler deploy --name <name> --secrets-file` through a temporary file it deletes after, and on Ctrl+C. The same name again updates that copy; another name makes a separate copy and never touches the first. *Verified locally* against a stand-in for Cloudflare (`test/commands/setup-script.test.ts`), and `npm run setup -- --dry-run` lists every step without contacting anyone.
- *Unverified until deployed.* (B12) **Nobody types which database a copy uses.** `scripts/lib/copy.ts` is the one place that decides, for `npm run setup`, `npm run deploy` and `npm run rehearse`. A new copy gets a database of its own name, made by setup, or used if it is there, empty and never used. A copy that exists uses what its Worker is bound to: read from Cloudflare (`wrangler deployments status --name <name> --json`, then `wrangler versions view <version> --name <name> --json`, whose `resources.bindings` holds `{ "type": "d1", "name": "DB", "id": "<database id>" }`); failing that, the database id the Deploy button wrote into the fork's `wrangler.jsonc`; failing that, `--database`, held to a stricter rule. Whose database it is comes from the database: the scripts write the copy's name into `database_owner` (`migrations/0014_database_owner.sql`) when they first set a copy up on it, and read it before they migrate, deploy or re-bind. A database marked for another copy, in use and not marked, or holding another app's tables stops the run before anything changes. The Worker neither reads nor writes that table. **The Wrangler behaviours this rests on were read in Wrangler 4.173.1's source and are stubbed in tests, not run. Each is a safe stop if wrong:**
  - *`wrangler secret list` says a missing Worker is `Worker "<name>" ... not found` or code 10007.* If the text differs, every script stops with "Cloudflare did not say whether a Worker called … exists" and changes nothing. No new copy could be made until the pattern in `scripts/lib/copy.ts` is fixed.
  - *`deployments status --json` prints `{ "versions": [{ "version_id" }] }` and `versions view --json` prints `resources.bindings` with the D1 binding's `id`.* If either shape differs, or the sign-in may not read them, the scripts say "could not read which database it uses, and they never guess", give the dashboard steps and stop. Updates then need `--database <name>`, and `--new-session-key` will not run at all; [deploy.md](deploy.md) has the by-hand steps.
  - *`d1 list --json` gives each database's `uuid` and `name`.* If not, the scripts stop with "Could not list the databases" or "is bound to a database that is not listed".
  - *`d1 execute <database id> --remote --json` accepts an id and prints `[{ "results": [...] }]`, and `sqlite_master` is readable.* If not, the scripts stop with "Cloudflare did not let the scripts read the database", before any write.
  - *`wrangler deploy` binds to the `database_id` in the built configuration when one is there.* The build is given the id that was checked. If Wrangler ignored it, it would fall back to the database name, which is the same database.
  - *The button's first build runs against a Worker Cloudflare has already made, with the five secrets set and no Backroom version live.* Inferred from Wrangler: under Workers Builds it checks `WRANGLER_CI_MATCH_TAG` against the Worker's tag and fails if the Worker is missing (`verifyWorkerMatchesCITag`), and `secrets.required` blocks a first deploy to a Worker that does not exist. The script handles all three states it could find: no Worker (it stops and points to setup only if there is no database either), a Worker with no deployment, and a Worker whose live version has no `DB` binding. The last two are read from `The Worker <name> has no deployments.` and from a `versions view` answer with no D1 binding. If Cloudflare words the first differently, the build stops with "could not read which database it uses, and they never guess". A placeholder Worker with no secrets listed yet is accepted inside Cloudflare's build, and anywhere when it has nothing deployed. That stop changes nothing, and would need the pattern in `scripts/lib/copy.ts` fixed.
  - *Cloudflare writes the chosen Worker and database names into the fork's `wrangler.jsonc`, and perhaps the database id* (its documentation says "customizations reflected in the newly created Git repository" and "update the Wrangler configuration ... for newly created resources (e.g. database IDs)"). With the id, the database is found by id. With only the name, by name. With neither written (the fork still says `backroom`), the script uses the database called `backroom`: on a first copy that is right; on a second copy that database is marked for the first, and the build stops with "is marked as belonging to the copy called backroom" and the advice to type a different database name. If the fork's `name` is not the Worker's, Cloudflare sets `WRANGLER_CI_OVERRIDE_NAME`, which the scripts obey as Wrangler does (`cli.js:106313`).
  - *The token Cloudflare's build runs with may list secrets, read deployments and versions, and query D1.* If it is refused one of these (Wrangler prints `[code: 10000]`, `[code: 9109]` or, for D1, `[code: 7403]`), then inside Cloudflare's build only the script goes on with the configured database, marks nothing, and prints "Not checked, because Cloudflare refused this build's token" with what was skipped. The Worker's fingerprint guard is then the only protection, as it was before round 4. A build is recognised by `WORKERS_CI=1` together with `WRANGLER_CI_MATCH_TAG`; with the second set, `wrangler deploy` itself refuses any Worker whose tag differs, so setting both by accident on a person's computer cannot get past the deploy. If the refusal comes with another code, the build stops with that read's message and nothing is deployed. Read the first build's log for the "Not checked" line.
  - *A copy made before this version has an unmarked database.* None exists yet. One would be refused with "is in use but is not marked", and [deploy.md](deploy.md), "Marking a database by hand", has the one statement.
- *Unverified until deployed.* (B12) **A copy serves nothing with a weak key.** A Worker whose `SESSION_KEY` or `TOKEN_KEY` is missing, shorter than 32 characters, or one of the values this repository has ever printed (`local-session-key-change-me`, `local-token-key-change-me`, `local-session-key`, `local-token-key`; `src/shared/keys.ts`) refuses every API request with 503 `not_configured` and a message naming the secret, shows "This copy of Backroom is not set up yet", and runs no scheduled job. `.dev.vars.example` holds the five names with no values. Local development gets keys made at random by `npm run dev-vars`, which `npm run dev` runs first; local test servers get this checkout's own random keys from `.wrangler/local-keys.json`. No key that works is written anywhere in the repository. *Verified locally* (`test/worker/deployment.test.ts`, `test/commands/dev-vars.test.ts`, `test/commands/fresh-clone.test.ts`).
- *Needs your decision.* (B12) **Each database is bound to the first copy that serves it.** On its first request or scheduled run, a Worker stores a fingerprint of its `SESSION_KEY` in the database's `deployment` table (an HMAC under a key derived from `SESSION_KEY` with its own label; never the key), atomically, so of two first requests only one claims it. A Worker whose key makes another fingerprint is refused every API request with 409 `database_claimed`, its pages show "This copy of Backroom cannot open its database", and its scheduled job writes nothing. The check is remembered per isolate: one HMAC and one D1 round trip the first time, two string checks after. The refusal page first asks "Did you just set this copy up?": yes means the copy was pointed at another copy's database and needs one of its own; the key command is offered only to a copy that was working and whose key was then changed. The page shows nothing from the server. Changing `SESSION_KEY` is done only with `npm run setup -- --name <name> --new-session-key`. That goes on only when Cloudflare itself confirms which database the Worker is bound to, the database is marked as that copy's, and the person types both names at a terminal after reading "The database X will accept only the copy Y from now on; any other copy using it will be refused". If it is cut short after the database was written it writes the old fingerprint back, says which step it stopped at without claiming what it cannot know, and running it again always repairs it, because each run makes a new key and needs nothing from an earlier one. *Verified locally* (`test/worker/deployment.test.ts`, `test/commands/setup-script.test.ts`, `e2e/b12-deployment.spec.ts`); unproven on Cloudflare. `src/worker/deployment.ts`, `migrations/0013_deployment.sql`.
- *Unverified until deployed.* (B12) **`npm run deploy` names its target first.** The Worker comes from `--name`, an exported `BACKROOM_NAME`, or `wrangler.jsonc`; the database is found as above, never from the Worker's name when the Worker exists. It prints both and where the database was read from, then builds, migrates, marks and deploys. A business that started with the button can update from a clone with only `--name <worker>`. With named copies set up from this clone and no name, it asks which at a terminal and stops elsewhere. For a copy that does not exist and has no database it points to `npm run setup`. The button's build runs the same script with no name. On its first build the Worker exists with its secrets and has never run, the database Cloudflare made is empty, and the script migrates it, marks it and deploys; [deploy.md](deploy.md), Way 1, lists the steps. Later builds update in place. A bare `npx wrangler deploy` uploads whatever was built last and checks nothing; [deploy.md](deploy.md) says to use `npm run deploy`. *Verified locally* against a stand-in (`test/commands/deploy-script.test.ts`).
- *Unverified until deployed.* (B12) **Run the rehearsal after the first deploy.** `npm run rehearse -- <address>` checks health, that every migration is applied, that sign-in hands over to Google and that the cron runs, and prints the CPU time Cloudflare reports for each request against the 8 ms budget and the 10 ms limit. It names the database the Worker is bound to, found the way setup and deploy find it, and fails when that cannot be confirmed. It tails the Worker named in a `workers.dev` address, or the one given with `--worker <name>`, and says when it saw no CPU figure and why. Set `BACKROOM_SESSION` to time the week, Today and the log trend (kept out of shell history; `--session` works but warns), and use `--watch 5` while you save a shift, approve a trade, enter a PIN on the tablet, open Today and import a file, to time those. `--writes` times a shift save on a rehearsal copy only (see the decision below); [deploy.md](deploy.md) shows how to make one, rehearse it, and delete it. *Verified locally* against a stand-in for the Worker and the tail (`test/commands/rehearse.test.ts`). Unproven: that `wrangler tail --format json` carries `cpuTime` for each event; if it does not, the rehearsal says "not reported" and the dashboard's Metrics page shows CPU time per invocation.
- *Unverified until deployed.* (B11) **Keep `SESSION_KEY` safe and do not change it lightly.** PINs are hashed with it as well as sessions. Changing it signs everyone out, signs every shared device out, and makes every PIN stop working until each person sets theirs again. Since B12 it also changes the database's fingerprint, so change it only with `npm run setup -- --name <name> --new-session-key`. It does not disconnect Google Calendar, which `TOKEN_KEY` locks.

## 3. Google setup

[google-setup.md](google-setup.md) is the owner's click-by-click guide. Make the client before deploying; add its two redirect addresses after, once you know the Worker's address (`npm run setup` prints them).

- *Unverified until deployed.* (B2, B6) **Make the Google Cloud project and OAuth client before the first real deployment.** [google-setup.md](google-setup.md) is the owner's guide, click by click: a client of type "Web application" with the Google Calendar API switched on, and two authorized redirect addresses, `https://<your-address>/api/auth/google/callback` for sign-in and `https://<your-address>/api/calendar/callback` for the calendar connection. The client ID and secret are two of the five answers setup asks for. Everything was built and tested against the fake Google server on this machine; no request has gone to the real Google yet.
- *Unverified until deployed.* (B6) **Set the consent screen to "In production".** In "Testing", Google cancels the calendar permission after seven days and the card then asks to reconnect every week. Nothing in the app can do this for you.

## 4. First run

- *Unverified until deployed.* (B12) **Open the address and sign in with the owner's Google account.** The first visit shows the sign-in page; after sign-in the owner gets the setup wizard: business, pay period, locations and hours, shifts, features. *Verified locally* on a fresh clone of this branch, migrated and started from nothing (see the B12 report).
- *Needs your decision.* (B12) **Invite the team** on the People page and send them the address yourself; the app sends no email.
- *Needs your decision.* (B9) **Decide the business's fields.** The demo has four invented ones. A real deployment starts with none; a manager or owner adds them in Settings or on the Shift log page under Fields.
- *Needs your decision.* (B11) **Switch the module on.** Shared devices are off for a new business. Turn on Shared devices in Settings, then each person sets a PIN from the account sheet on their own phone, and a manager opens the app on the tablet, signs in as themselves, and chooses Devices, then Use this browser.

## 5. Import history

[import.md](import.md) is the owner's guide: the standard file, how dates and times are read, matching names, and what an import does.

- *Needs your decision.* (B12) **Get your old schedule into the standard file.** If it is one row per shift already, save it as CSV and import it from Settings, Schedule history. If it is drawn as blocks per day, copy `scripts/examples/sheet-to-csv.ts`, adapt its column options to your sheet, run it on your own computer, and import what it writes. Check the sections and years it prints, and the rows it could not convert.
- *Needs your decision.* (B12) **Check how times were read before confirming.** The check step shows the rule for times with no am or pm (by default a start of 7 to 11 is the morning, 12 is noon and 1 to 6 the afternoon; the end is the first time after the start), the first shifts as read, and a **Mornings start at** control. A shop that opens before 7 should change it.
- *Needs your decision.* (B12) **Add anyone who has left but is not in Backroom**, on the People page, then remove them, before importing their history. Adding makes an invitation, so do the two straight away. Someone already in Backroom who has left is offered in the list as "has left"; their past shifts import and they stay unable to sign in.
- *Verified locally.* (B12) **A second import of the same file adds nothing**, and an import that stopped part way can simply be run again. Shown in the Worker tests and the browser test that imports 750 rows twice.
- *Verified locally.* (B12) **Imported history never goes to Google Calendar.** Only an upcoming shift in a published week is queued, and only while a calendar is connected (Worker test). Weeks that are over are made published so their hours count; new weeks from this one on start as drafts, and an existing week keeps its state (see the import decision below).
- *Unverified until deployed.* (B12) **Import a real year of history on the real deployment** and look at the Hours page for a past pay period. The 750-row browser test and `npm run perf -- import` show the preview and the import are quick and each request stays small, locally; the real CPU time per request is read by `npm run rehearse -- <address> --watch 5` while you import.

## 6. Walk through every feature

Do this on the deployed app, with at least the owner, a manager and one staff member signed in on their own devices, and the shop tablet. Each line says what to do and what you should see. Anything that differs is worth a note.

**Laptop, as the owner.**

1. Settings: edit the business, a location's hours, a shift template and a special day. Each sheet saves and the card shows the new value.
2. People: invite a manager and a staff member by their Google email. They appear as invited, then active after their first sign-in.
3. Schedule: build next week from the shift templates, drag a shift to another day and person, then publish. Staff see the week only after publishing; a conflict (double booking, time off, availability) shows a warning you can save over.
4. Copy last week into an empty week. Shifts of people who left and shifts on closed days are left out; conflicts are copied and marked.
5. Hours: open a pay period, expand a person, export the CSV and open it in your spreadsheet. Totals match the page; a name starting with `=` stays text.
6. Settings, Schedule history: import a small CSV, then the same file again. The second check shows every row as already in Backroom.
7. Settings, Calendar: connect Google, then publish a week. Within a minute or two each person gets a share email and sees their shifts in a calendar named for the business.
8. Announcements and Handbook: post an announcement, add a handbook page with headings and a link, reorder pages. Staff see the announcement as unread until they open it.
9. Shift log: add a number field and a yes/no field; on a later day open the trend for the number field.

**Phone, as a staff member.**

10. Sign in with Google. Today shows your next shift, today's checklists and tasks, and unread announcements.
11. Schedule shows your shifts by day with no sideways scrolling. Time off: request a day off; the manager sees it waiting and answers; you see the answer on Time off.
12. Availability: mark a weekday unavailable. A manager scheduling you that day sees a warning.
13. Trades: offer a published shift; a coworker accepts on their phone; a manager approves. The shift moves to them and their calendar follows.
14. Account sheet: set a PIN (needed for the tablet), switch light and dark, install the app to the home screen.

**The shop tablet, as a manager first.**

15. Switch on Shared devices in Settings. On the tablet, sign in as a manager, open Devices, and enrol it for one location. It now shows that location's Today and schedule, signed in as the shop.
16. A staff member on today's schedule taps a checklist item: the tablet asks for their name and PIN, records the tick under their name, and ends their turn after a minute idle or twenty minutes at most.
17. Five wrong PINs lock that name for 15 minutes; ten on one tablet lock the tablet. Settings, People, trades and hours are never reachable from it.
18. From your phone, remove the tablet under Devices. Its next tap lands on the sign-in page.

**Over a day.**

19. The next morning's checklists and recurring tasks appear without anyone opening the app; a trade left unanswered past its shift lapses.

Section 9 lists what of this only a real device or Google account can confirm.

## 7. Decisions made on your behalf

Each is *Needs your decision*: it works as built, and you may want it otherwise. Each phase names where its decisions are changed.

### From B12, import and setup

Where to change these: given on each item.

- *Needs your decision.* **One standard import file, and nothing about any one spreadsheet in the app.** Other shapes are converted outside the app. Change the format in `importRowSchema` and `readRow` in `src/shared/importFormat.ts`, with `docs/import.md`.
- *Needs your decision.* **A time with no am or pm: a start from 7 to 11 is the morning, 12 noon, 1 to 6 the afternoon; the end is the first time after the start.** The owner can move the morning hour per import. The default is `DEFAULT_MORNING_FROM` and the rule is `readTimes` in `src/shared/importFormat.ts`.
- *Needs your decision.* **Dates are month first unless the owner picks day first.** The default is in `Import.tsx` (`dayFirst: false`).
- *Needs your decision.* **Weeks the import creates: published when the week is over, draft otherwise; a week that exists keeps its state.** So past hours count at once. A shift dated today or later that lands in a week **already published** is seen by staff as soon as the import runs, and goes to Google Calendar when one is connected; only shifts in draft weeks wait for a manager. The check step counts the three apart (staff see at once, into draft weeks, past shifts as history), and the import button appears only after the owner ticks that they know which is which. An imported shift in an existing draft week in the past does not count toward hours until that week is published. `importShifts` and `ImportedWeek` in `src/worker/schedule/shifts.ts`.
- *Needs your decision.* **Imported shifts are keyed by person, date and start**, checked inside the insert. A real second shift with the same person, day and start is treated as the same shift. No migration was added: a unique index could not be created on a deployment that already holds such a pair. `importShifts` in `src/worker/schedule/shifts.ts`.
- *Needs your decision.* **Conflicts in history are imported and flagged, not dropped.** Double bookings and approved time off are checked for every row; availability only for upcoming rows, because it describes the weeks ahead. `planImport` in `src/worker/import/schedule.ts`.
- *Needs your decision.* **A shift on a closed day is skipped and listed**, because a closure is the one hard refusal for a shift. Upcoming shifts for someone who has left, or at an archived location, are skipped too. `planImport`.
- *Needs your decision.* **The importer never creates a person**, not even a former one. Add and remove them on People first. You could ask for an "add as former team member" choice in the name matching.
- *Needs your decision.* **Name matching tries the owner's choice, the exact name, the name ignoring case and spaces, then the email**, and leaves ambiguous names to the owner. `matchValue` in `src/worker/import/people.ts`.
- *Needs your decision.* **Limits: a file of up to 2 MB and 5,000 rows, sent 40 rows per request, a part refused over 128 KB.** `MAX_IMPORT_BYTES`, `MAX_IMPORT_ROWS` and `IMPORT_CHUNK_ROWS` in `src/shared/importFormat.ts`, and the body limit in `src/worker/routes/import.ts`.
- *Needs your decision.* **The import page works on a phone**, with wide tables scrolling inside their own box, though a laptop is easier. The plan's first wording asked for a "needs a larger screen" message; the operator's later instruction asked for a usable phone page. `src/app/pages/Settings/Import.tsx`.
- *Needs your decision.* **The rehearsal's writes run only against a business named with "Rehearsal"**, and add, edit and remove one shift on 2099-12-30. Each write is checked; whatever happens, it then removes every rehearsal shift it finds on that date and ends by listing what it made and whether each thing is gone, failing if a shift is left. The empty draft week the shift was in stays, because the app cannot delete a week; staff never see it. `writesAllowed` and `removeRehearsalShifts` in `scripts/rehearse.ts`.
- *Needs your decision.* **`npm run setup` keeps the names `backroom` for the Worker and the database.** Two businesses on one Cloudflare account would need different names: change `name` and `database_name` in `wrangler.jsonc` and `DATABASE` in `scripts/setup.ts`.
- *Needs your decision.* **The example converter puts each month section in the year nearest the section before it**, so December then January rolls over and October after January stays in the year before. A sheet with sections far out of order needs `--year` per run or an edit. `nearestYear` in `scripts/examples/sheet-to-csv.ts`.

### From B1, scaffold, database and app shell

Where to change these: `src/app/styles/tokens.css` for colours, `src/app/routes.tsx` for `/dev/ui`, `playwright.config.ts` for browsers, `wrangler.jsonc` and `package.json` for the deploy.

- *Needs your decision.* **The app stays on Wrangler, not the new `cf` tool.** Cloudflare's newest Vite plugin (2.x) and its `cf` command want a `cloudflare.config.ts` file. Cloudflare's deploy button page, read on 2026-12-13, says that for `cf` projects the button ignores the `deploy` script and does not ask for secrets. Backroom needs both, to run the migrations and to collect the five secrets. So the build uses `wrangler.jsonc` and the 1.x line of the Vite plugin, which Cloudflare still publishes. `wrangler` prints a banner that recommends `cf`. You could ask for a move to `cf` later, once its button support covers migrations and secrets.
- *Needs your decision.* **The database has a name and no id in `wrangler.jsonc`.** Local development, local migrations, the tests and `wrangler deploy --dry-run` all work in that shape, checked on this machine. Whether the deploy button then creates the database on a real account is still unproven until B12.
- *Needs your decision.* **The accent colour is a deep green-teal, with a neutral warm grey around it.** It reads as calm and belongs to no trade. All colours live in `src/app/styles/tokens.css`, so a different accent is a change to seven lines.
- *Needs your decision.* **A components page ships at `/dev/ui`.** It is not in the navigation. It shows every shared control and lets the browser tests exercise dialogs, sheets and toasts. You could ask to leave it out of production builds.
- *Needs your decision.* **Browser tests run in Chromium only.** Safari and Firefox are not installed by `npm run e2e`. The styles keep fallbacks for both. You could ask for a WebKit project in `playwright.config.ts`.

### From B2, sign-in, people, invites and the setup wizard

Where to change these: `src/shared/domain.ts` for who may change whom, `src/worker/auth/session.ts` for session length, `src/shared/payPeriod.ts` for pay periods, `src/app/pages/Setup/` for the wizard, `src/worker/auth/google.ts` for sign-in checks.

- *Needs your decision.* **Invites do not send email.** The app has no mail service. An invite adds the person, and the People page tells the inviter to send them the app's address. They join the first time they sign in with that Google account. You could ask for email through Cloudflare Email Service, which needs a domain you own.
- *Needs your decision.* **A manager can invite and remove staff only.** Only an owner can make someone a manager or an owner, change a manager, or remove one. The app refuses to remove or demote the last active owner. You could ask for managers to have no people powers at all.
- *Needs your decision.* **Closing before opening is an error unless "Open past midnight" is on.** The plan's check wants a closing time before the opening time caught as a mistake. A bar that closes at 2 AM is not a mistake. Each location has an "Open past midnight" switch that allows it.
- *Needs your decision.* **Tasks and checklists are one module, and shared devices is a module.** The switch list follows the feature list. B1 had tasks and checklists as two ids.
- *Needs your decision.* **Appearance moved out of Settings.** Light and dark is a choice per device, and Settings is for owners only. It now sits in the account sheet with Sign out, which every person can open from their name in the sidebar or their initial in the phone's top bar.
- *Needs your decision.* **A session lasts 30 days and renews while it is used.** Someone who opens the app at least once every two weeks stays signed in. Removing a person ends all their sessions at once.
- *Needs your decision.* **Pay periods.** Weekly and two-weekly periods count from a first day the owner picks. Twice-monthly is the 1st to the 15th and the 16th to the end of the month. Monthly is the calendar month.
- *Needs your decision.* **The wizard suggests shifts.** It offers Morning and Afternoon, cut from the first location's opening hours. The owner can edit, remove or skip them. Special days are set in Settings, not in the wizard.
- *Needs your decision.* **The ID token's signature is not checked.** The Worker receives the token straight from Google's token endpoint over TLS, in answer to a request that carried the client secret. OpenID Connect accepts that as proof of the issuer. The Worker does check the audience, issuer, expiry, nonce and verified-email claims. This keeps heavy cryptography out of the 10 ms budget.
- *Needs your decision.* **`OWNER_EMAIL` matters only before setup.** It decides who may run the wizard. After setup, the people list decides who may sign in, and the last-owner rule prevents a lockout.

### From B3, the schedule

Where to change these: `src/worker/schedule/shifts.ts` and `week.ts` for schedule rules, `src/app/pages/Schedule/` for the week grid and day list.

- *Needs your decision.* **A person cannot be double-booked.** The app refuses a shift that overlaps another shift of the same person, at any location, and says so under the start time. The features page says the app "flags" double bookings. A refusal is the safer reading, because two overlapping shifts would also count twice in the hours. You could ask for a warning that a manager can override.
- *Needs your decision.* **A closed special day takes no shifts.** The grid hatches the day and offers no add button, the editor greys the day out, and the Worker refuses the save. A special day with its own hours takes shifts as usual. Ordinary closed weekdays, the ones with no opening hours, still take shifts, because stocktakes and deliveries happen on them.
- *Needs your decision.* **Publishing cannot be undone.** A published week stays published. Every later change to it shows to staff at once. The Publish button asks once before it publishes. You could ask for an "unpublish" action, which would also have to remove calendar events once B6 lands.
- *Needs your decision.* **A week is published per location.** Each location has its own draft or published state for each week.
- *Needs your decision.* **Copy last week only fills an empty draft week.** It leaves out a shift whose day is now a closure, whose person has left the team, or whose person already works then at another location, and it says how many it left out.
- *Needs your decision.* **A shift moves inside its own week.** Dragging, the Alt and arrow keys, and the Day field in the editor all stay within the week on screen. To move a shift to another week, remove it and add it there.
- *Needs your decision.* **Staff open the schedule on "My shifts", managers on the team week.** Both can switch. Staff see the team view read-only, and only for published weeks.
- *Needs your decision.* **Hours count real time.** A shift over a daylight saving night is an hour shorter or longer than its clock times, and the totals say so. A shift that ends after midnight counts wholly on the day it starts.
- *Needs your decision.* **The demo fixture carries three shift templates and two weeks of shifts.** The published week is always the current week and the draft is the week after, counted from the day the fixture is seeded.
- *Needs your decision.* **The Today page shows the signed-in person's shift for today**, or their next one.

### From B4, availability, time off and conflict warnings

Where to change these: `src/shared/conflicts.ts` for what counts as a conflict, `src/worker/schedule/timeoff.ts` for time off, `src/shared/domain.ts` for who decides.

- *Needs your decision.* **A conflict is a warning, not a wall.** A shift on approved time off, outside a person's availability, or on top of another of their shifts is held back once. The editor lists each reason by name and the button changes to "Save anyway". Dragging or stepping a shift with the keyboard asks the same question in a dialog. This replaces the B3 rule that refused a double booking outright. A closed special day is still refused.
- *Needs your decision.* **A conflicting shift stays marked.** The week grid shows a warning mark on the shift, and the day list on a phone writes the reason under it, for as long as the conflict lasts. So time off approved after a shift was placed shows up on the schedule. A screen reader hears the reason as part of the shift.
- *Needs your decision.* **Two overlapping shifts both count toward hours.** Once a manager keeps a double booking, the hours add up both shifts. The mark on each is the reminder.
- *Needs your decision.* **Copy last week brings conflicting shifts along.** The copied week is a draft, each conflicting shift is marked, and the message says how many. Leaving them out would hide who usually covers that slot. A shift on a closed day or for someone who has left is still left out and counted. The Publish confirmation says how many shifts are in conflict. You could ask for copy to leave conflicting shifts out instead.
- *Needs your decision.* **Availability is three choices per weekday.** Available, unavailable, or set hours. Set hours may run past midnight, such as 5 PM to 1:30 AM. A shift is checked against the day it starts on and, when it runs past midnight, the next day too.
- *Needs your decision.* **Time off is whole days.** A request covers a first and a last day, at most 90 days, and cannot lie wholly in the past. A person cannot hold two pending or approved requests for the same day.
- *Needs your decision.* **Who answers a request.** A manager answers for staff. Only an owner answers a manager's or an owner's request, their own included, so a one-owner business is never stuck. The person who asked can cancel a pending or an approved request. Whoever could have answered can cancel approved time off too.
- *Needs your decision.* **An answer is final except for a cancel.** A declined request cannot be approved later. The person asks again.
- *Needs your decision.* **Staff see no one else's time off or availability.** The team view of a published week shows staff the shifts only. Managers and owners see time off, availability and conflicts.
- *Needs your decision.* **Managers approve from the Time off page.** It opens on Approvals for a manager, with the count in the tab. The count is not yet on the navigation itself, because the navigation has no badge slot. The hook for it exists.
- *Needs your decision.* **The approval queue shows the shifts a request overlaps**, published and draft, before the manager decides, and the confirmation repeats them after an approval.

### From B5, shift trades and cover

Where to change these: `src/worker/schedule/trade.ts` for trade rules and their time limits, `src/app/pages/Trades/` for the page.

- *Needs your decision.* **A trade gives a shift away.** A person offers one of their published shifts, by name to one coworker or to anyone free to work it. A coworker takes it, a manager approves, and the shift moves. There is no two-way swap of two shifts; two people who want one make two offers. You could ask for a swap later.
- *Needs your decision.* **Every trade needs a manager's yes.** Taking a shift never moves it by itself. A manager answers trades between staff, and only an owner answers a trade a manager or owner is part of, the same rule as time off.
- *Needs your decision.* **An offer to anyone shows only to people free to work it.** Someone already working then, on approved time off, or outside their availability does not see it. When offering by name, the list holds only coworkers who are free.
- *Needs your decision.* **Staff cannot take a shift that conflicts.** Taking it is refused with the reason, such as "Priya Lark already works 12:00 PM – 8:00 PM on Tuesday, May 4". A conflict that appears after someone took the shift is shown to the manager in the approval queue, and the button reads "Approve anyway". Approving over it is recorded in the audit trail as an override, the same as saving a shift over a conflict.
- *Needs your decision.* **A declined trade is over.** The shift stays with the person who offered it, and both people see the answer and the manager's note. The person can offer it again.
- *Needs your decision.* **The named coworker can turn an offer down.** The offer then ends as declined.
- *Needs your decision.* **The person offering cancels until a manager answers**, and so can whoever could approve it. Cancelled and declined trades stay in My trades for two weeks.
- *Needs your decision.* **An offer ends when its shift starts.** Every page shows it as expired from that moment and nobody can take it. The cron writes the state every five minutes, and a tap on the trade writes it on the spot. The navigation count only reads.
- *Needs your decision.* **One open offer per shift.** Offering a shift that is already on offer is refused until that offer is cancelled.
- *Needs your decision.* **A manager who removes or edits a shift wins.** Removing a shift removes its trades. Any other edit to the shift (its times, day, note or person) ends an open trade as "Shift changed", because the coworker agreed to the shift as it was offered. Both people see it in My trades, and the person can offer the edited shift again at once.

### From B6, Google Calendar sync

Where to change these: `src/worker/calendar/outbox.ts` for what is sent and when, `src/worker/calendar/client.ts` for Google calls, `src/worker/cron.ts` for the schedule.

- *Needs your decision.* **Changes are sent by the cron only, not from the request that made them.** The brief asked for both. On the free plan, work a request does after answering counts against that request's CPU, and the probe measured the extra send at about 6 ms on top of a save (see the report). The cron ticks every minute and each tick sends up to 15 Google calls, so a change reaches Google within a minute or two. The other cron jobs still run every fifth minute, decided from the scheduled time. The busiest tick uses 25 of the 50 subrequests (the count is in `src/worker/cron.ts`). A tick with nothing to send costs one D1 read and no write. You could ask for the request tail back on a paid plan.
- *Needs your decision.* **A change Google keeps refusing stops after ten attempts** (about four hours of backoff). A change waiting on Google being down or rate limiting never stops: it retries at most hourly for as long as the outage lasts and is sent once Google answers, with nobody pressing anything. During an outage the account is paused until the next retry time, so the ticks in between cost one read each. A refusal that waiting cannot fix (a missing permission, a rejected request, an event id Google will not release) shows as **Needs attention** with its reason on the calendar card. A new change to the same shift or person, a reconnect, or Resync tries it again. A shift whose person has no calendar yet waits with its own backoff, or until the calendar is made, so it never holds up anyone else's changes; it stops only if its person's own row has stopped.
- *Needs your decision.* **Settings that every event shows resend by themselves.** Renaming the business or changing its time zone queues every published shift from today on, and renames every calendar for a new business name. Renaming a location or changing its address queues that location's published shifts from today on. Events of past shifts keep the old details: those shifts are over, and rewriting weeks of history would spend Google calls on nothing anyone acts on. Resync rewrites the last four weeks if the owner wants them changed too.
- *Needs your decision.* **Each event's id is made from the shift and the calendar it is in,** so a shift that moves to someone else, or a calendar made again, never reuses an id Google holds in another calendar.
- *Needs your decision.* **Nothing is queued while Google is not connected,** so the outbox cannot grow. Connecting queues every person and every published shift from four weeks ago onwards (`SYNC_HISTORY_DAYS`). A later change to an older shift still syncs. Switching the module off pauses sending; rows wait, at most one per person and shift.
- *Needs your decision.* **Resync rebuilds everything:** it sends every event and every share again, which repairs a calendar someone deleted or changed at Google.
- *Needs your decision.* **The owner's Google account is not shared with itself.** If an owner's email is the connected account, their calendar is simply theirs.
- *Needs your decision.* **A person who leaves loses their calendar:** the app deletes it at Google, so their events go with it. Their shifts stay in the schedule under the removed person. Inviting the same email again brings the same person back with a new calendar and their published shifts. Inviting a different address (the guide's advice when Google refuses an address) makes a new person: a manager moves the upcoming shifts to them, and each published one then syncs to the new calendar.
- *Needs your decision.* **Rotating `TOKEN_KEY` forces a calendar reconnect.** The stored Google token can no longer be read, so the card asks the owner to reconnect. No shift or waiting change is lost; after reconnecting, every person and every published shift from the last four weeks is checked and resent where needed.
- *Needs your decision.* **Connecting a different Google account leaves the previous account's calendars behind.** They stay in that account, still shared with staff and no longer updated, so staff would see a second, stale schedule. The app cannot delete them: it only ever held that account's token, and it gives the token back. Deleting them first was considered and left out: it would need the old token kept beside the new one and a second sending path. Instead the calendar card shows a notice naming the previous account until the owner presses **I deleted them**, and the guide gives the steps.
- *Needs your decision.* **Connecting a different Google account gives the previous account's token back to Google.** A refusal for missing lasting access (`no_refresh`) or for an unticked permission (`scopes`) gives back the token it was handed, unless it belongs to the connected account: a reconnect that fails must leave a working connection working. Either revoke is best effort: a failure does not stop the connection and no token is logged.
- *Needs your decision.* **Calendar names are "Business shifts · Person"**, so the account holding them can tell them apart. Events are titled "Shift at Location", with the location's address, the business name and the shift's note in the description: only what that person already sees in the app.
- *Needs your decision.* **Connecting asks for `openid email` as well as the two calendar scopes,** only to show which account owns the calendars.
- *Needs your decision.* **Disconnecting gives the permission back to Google but leaves the calendars,** still shared and no longer updated. The guide says how to delete them. Deleting dozens of calendars in one request would not fit the free plan's limits.
- *Needs your decision.* **No unpublish exists in the app yet.** When one is added, it queues the week's shifts with `queueWeekIfChanged` after its write, and their events go away by themselves.
- *Needs your decision.* **An email cannot be changed in the app yet.** The sync handles a changed address (it unshares the old one and shares the new one), and a future edit route needs only `queuePersonIfChanged`.

### From B7, hours

Where to change these: `src/worker/schedule/hours.ts` and `hoursCsv.ts` for the report and the file, `src/shared/payPeriod.ts` for periods.

- *Needs your decision.* **Hours come from published shifts only.** There is no timesheet and no approval step. When a manager edits or reassigns a shift, the hours change with it the next time the page loads. Draft weeks never count. A manager sees a note naming the draft weeks in the period that were left out, with a link to each. Staff never see drafts.
- *Needs your decision.* **A shift counts in the pay period of the day it starts.** A shift from 8 PM on the last day of a period to 3 AM the next morning counts wholly in the earlier period.
- *Needs your decision.* **Hours are real time worked.** A shift over a daylight saving night counts the hour the clocks add or remove, as the schedule's totals already do.
- *Needs your decision.* **The page shows hours two ways.** `19 h 30 min` for reading and `19.50` for payroll. The CSV uses the decimal, with two places. A person's total row comes from their minutes, so it can differ by 0.01 from the sum of the rounded rows above it when shifts have odd minutes (three 20-minute shifts are 0.33 each and 1.00 together).
- *Needs your decision.* **Staff see only their own hours, under the title "My hours".** They cannot export. Managers and owners see everyone, for one location or for all of them, and can export.
- *Needs your decision.* **The export has no grand total row.** One total row per person keeps a SUM over the Hours column from counting each person twice. A grand total would do the same.
- *Needs your decision.* **A cell that starts with `=`, `+`, `-` or `@` gets a leading apostrophe** in the CSV, so a name typed as a formula shows as text in a spreadsheet and never runs.

### From B8, tasks and opening and closing checklists

Where to change these: `src/worker/tasks/` for checklists and tasks, `src/shared/domain.ts` (`mayWorkOn`, `WORK_GRACE_MINUTES`) for who may tick.

- *Needs your decision.* **Checklists are edited by the owner, in Settings.** Settings is the owner's page, so the checklist editor lives there, and the API for checklists allows the owner only. Managers assign tasks and repeating tasks, and see every day's progress in the day view at `/day/<date>`, linked from Today. You could ask for managers to edit checklists too, which needs a page of their own outside Settings.
- *Needs your decision.* **Only people on shift can tick.** Staff may tick items and complete tasks on the day itself and only at a location where they have a published shift. Managers and owners may on any day, which also lets them correct a past day; every tick and untick is in the audit trail with who and when. Someone with no shift sees the checklists read-only, with a sentence saying why.
- *Needs your decision.* **A tick belongs to the first person who ticked.** Two people ticking the same item at once keep the first name. Unticking clears it, whoever ticked it, and the audit record names who had ticked it.
- *Needs your decision.* **The wizard offers Opening and Closing, empty.** With tasks and checklists switched on, the wizard creates an Opening and a Closing checklist at every location, each running every day and with no steps. A checklist with no steps never appears on Today, so nothing shows until the owner adds steps in Settings. The owner can switch either off in the wizard.
- *Needs your decision.* **A checklist runs on chosen weekdays.** It shows on Today only on those days. A closed day still gets its checklists if its weekday is chosen; change the days in Settings for a regular closed day.
- *Needs your decision.* **Today's checklists are made when the day is first needed.** The cron makes them on its first tick after midnight, business time, and opening Today makes them too if the cron has not run yet. Once made, a day keeps its copy: editing a checklist in the afternoon changes tomorrow's, not today's. The editor says so.
- *Needs your decision.* **A removed task stays removed.** Removing one day's copy of a repeating task does not bring it back on the next cron tick. Stopping a repeating task keeps the copies it already made.
- *Needs your decision.* **A task on a shift becomes a whole-day task if the shift is removed.**
- *Needs your decision.* **A tick made offline is held only by the open page.** It shows as "Not saved yet" on the row and is sent again when the connection returns, and every eight seconds meanwhile. Closing the page before then loses it. There is no service worker or offline storage, as the brief asked.

### From B9, the shift log

Where to change these: `src/shared/log.ts` for field kinds and limits, `src/worker/log/` for writes, `src/app/pages/Log/` and `src/app/pages/Today/ShiftLog.tsx` for the pages.

- *Needs your decision.* **Managers define the fields, not only the owner.** The brief has a manager define a field, so the field API allows managers. The editor shows in Settings for the owner and at `/log/fields` for managers, the same component in both places. Checklists stay owner-only as B8 chose.
- *Needs your decision.* **A field's kind never changes, and a field is archived rather than deleted.** That keeps every recorded value readable, and lets a renamed field show its past values under the new name, as the brief asks. Entries therefore do not copy the label they were recorded under. To change a field's kind, archive it and add a new one. An archived field can be restored; its name must not clash with an active field's.
- *Needs your decision.* **Changing a range or making a field required applies from then on.** Values recorded before stay as they were, even outside the new range.
- *Needs your decision.* **An entry belongs to a person's day at a location, not to a shift row.** Removing or moving a shift does not delete what was logged; the day view shows the entry under the person with "No shift on the schedule". Two shifts by one person at one location on one day share one log.
- *Needs your decision.* **Who may write is the checklist rule.** Staff write their own log at a location where they hold a published shift that day, until two hours after it ends, past midnight included. Managers and owners may write or correct anyone's log on any day, through the API; the day view says "corrected by" when someone else last changed a value. The day view itself is read-only in this phase.
- *Needs your decision.* **Required means it cannot be cleared.** Fields save one at a time as staff leave them, so "required" cannot block a whole form. A required field refuses an empty value, and the day view marks it "Missing" until it is filled in.
- *Needs your decision.* **A times field stores the moment of the tap from the phone's clock.** That keeps the true time of a tap made on a slow connection. The Worker refuses a moment more than ten minutes ahead of its own clock. A list holds at most 48 times.
- *Needs your decision.* **The trend is the daily total.** For each day it adds every entry of the field, across people and locations, and draws one column per day with gaps for days with nothing logged. The table under the chart lists the same totals, linked to each day. An average would suit some fields better; that would be a per-field setting.
- *Needs your decision.* **The shift log has its own page for managers,** "Shift log" at the end of the navigation, with the trend and the fields. The day view at `/day/<date>` now opens when either tasks or the shift log is on.

### From B10, announcements and the handbook

Where to change these: `src/worker/routes/announcements.ts` and `handbook.ts`, `src/app/lib/markdown.ts` for what Markdown may do.

- *Needs your decision.* **Markdown, with no HTML.** Posts and pages are written in Markdown with formatting buttons and a preview. Anything typed as HTML shows as the text that was typed. Links work for web addresses, email addresses and paths inside the app, and web links open in a new tab. Images show only from web addresses, and there is no image upload. You could ask for uploads, which need an R2 bucket.
- *Needs your decision.* **A post's date is its last day.** "Last day to show it" is the final date staff see the post, in the business time zone. The day after, it moves to Past, which only managers and owners see. A post with no date stays until someone deletes it. A post that is already past its last day cannot be marked as read.
- *Needs your decision.* **Who counts as a reader.** "Read by 3 of 5" counts active people only. Someone invited who has never signed in is not counted. The author counts as having read their own post.
- *Needs your decision.* **Managers see who has read each post.** Staff see only their own read state. Managers and owners can post, pin, edit and delete any post, including one an owner wrote. Deleting a post also deletes the record of who read it.
- *Needs your decision.* **No notifications.** A new post shows as a count in the navigation and on the Today page, refreshed every minute and whenever the app comes back to the front. The app sends no email or push messages.
- *Needs your decision.* **Handbook pages save over each other only knowingly.** If two managers edit the same page, the second save is refused with a message asking them to copy their text and reload. Reordering saves after each move.
- *Needs your decision.* **Search is simple.** It matches the words typed, anywhere in a title or the text, ignoring case, with title matches first. It does not match word endings or spelling mistakes.

### From B11, shared store devices and installing to a home screen

Where to change these: `src/worker/auth/device.ts` and `pin.ts` for turns, PINs and lockouts (`PIN_IDLE_SECONDS`, `TURN_MAX_MINUTES`, `PIN_SETS_PER_HOUR`), `src/worker/auth/guard.ts` and `test/worker/device.test.ts` for what a device may reach, `public/` and `src/worker/routes/manifest.ts` for installing.

- *Needs your decision.* **A device is enrolled by a signed-in manager or owner, on the device itself.** There are no enrolment codes or links to leak. Enrolling ends the manager's own session on that browser, so the tablet never keeps their rights. A device in daily use stays signed in. One left unused is signed out between 15 and 30 days after it was last used, as personal sessions are.
- *Needs your decision.* **A device is a session of its own kind with the least the brief allows.** It can read Today, the schedule and the handbook for its own location only, and tick checklist items and complete tasks there. After a PIN it also shows and saves that person's own shift log at its location, the same fields and save states as on their phone. Every other route refuses it, whatever role the person who entered a PIN has: the shift log's fields, day view and trend, and every trade route. A manager who enters their PIN on the tablet still cannot reach settings, people, anyone's hours, exports or devices from it.
- *Needs your decision.* **On the tablet everyone has staff rights, managers and owners included.** A manager who enters their PIN can tick, complete and log only what a staff member on shift could: today's items and their own log at that location while they are on shift. To tick something for another day, or correct someone else's log, they use their own phone or computer.
- *Needs your decision.* **Trades are not on the tablet.** Offering, taking, cancelling, declining and approving a shift trade is a personal decision made on one's own phone, so the tablet shows no Trades page or count and the Worker refuses every trade route from it.
- *Needs your decision.* **Someone covering a shift that is not on the schedule gets onto the tablet once a manager publishes a shift for them.** The tablet lists only people on the published schedule at its location today or yesterday, and the shift also opens their log there.
- *Needs your decision.* **One person's unsaved change never becomes the next person's.** Each tick, task completion and log change is sent as the person who made it, the first time and on every retry, and the Worker refuses any change from the tablet that does not name the person acting at that moment. Done with changes still saving asks first: keep working, or finish and lose them. A turn that runs out with changes unsaved drops them, puts each ticked row back to what was saved, and says on the device bar how many of that person's changes were not saved, ticks and log together. A tick that could not be sent is never sent again under the next person, and nothing sent again in the background ever opens the PIN prompt. Typing in a log field counts as activity, so a long note does not end the turn; a minute with no typing and no taps still does.
- *Needs your decision.* **A browser is either the shop's tablet or someone's own, never both.** Nobody can sign in with Google on a browser that is a shared device; the sign-in page says so. If someone did sign in there anyway, their session is ended the next time the tablet is used. When a device is removed or expires, the tablet is signed out completely, so it never falls back to a person's account.
- *Needs your decision.* **To manage the app from the tablet itself, remove its device mode first.** On your own phone or computer, open Devices and remove the tablet. Its next tap lands on the sign-in page, and you can sign in there as yourself. To make it the shop's tablet again afterwards, open Devices on it and choose Use this browser, which signs you out of it.
- *Needs your decision.* **People identify themselves by tapping their name, then entering a PIN.** The tablet lists only active people with a PIN who are on the published schedule at its location today or yesterday, whatever their role. A manager or owner who works there appears like anyone else; one who is not on that location's schedule does not, and the tablet takes no PIN for them. It shows names and nothing else.
- *Needs your decision.* **A PIN entry lasts 60 seconds after the last action**, and Done ends it at once. Within that minute someone else at the counter could act under the same name, so the device shows whose name is in use.
- *Needs your decision.* **A turn ends 20 minutes after the PIN was entered, however busy the person keeps it.** The Worker enforces it, so a stuck key or a page left typing cannot keep a name in use forever. When it happens the device bar says the person's turn reached its 20 minute limit, with an Enter PIN again button; the page stays where it was. Changes not yet accepted at that moment are dropped and counted in the same notice, as at any other turn end, and text still being typed in a log field goes with the person's log. Entering the PIN again starts a new 20 minutes.
- *Needs your decision.* **PINs are 4 to 8 digits, and two people may have the same one.** Runs such as 1234 and repeated digits are refused. The tablet asks for a name before the PIN, so a shared PIN never mixes two people up. The plan asked for a PIN a coworker uses to be refused, but that refusal would let anyone test PINs until they knew every PIN in use, so it was dropped: setting a PIN tells nobody anything about anyone else's. Each person can set their PIN five times in an hour, and every set or removal is recorded in the audit trail with who and when, never the PIN.
- *Needs your decision.* **What a PIN protects, and what it does not.** A PIN is hashed with HMAC-SHA256 under `SESSION_KEY` and a random salt of each person's own. A copy of the database alone reveals no PIN. Anyone with both the database and the key could find every PIN in seconds; no hash that fits the free plan's few milliseconds of CPU could stop that for a 4 digit code. Guessing at the counter is held back by lockouts: five wrong PINs for one name since that person's last right one lock that name for 15 minutes on every device, and ten wrong PINs on one device within 15 minutes, for any names, stop it taking PINs for 15 minutes. Someone entering their own right PIN clears only their own count, never the device's. Lockouts and every PIN entry that works are recorded in the audit trail, with the device.
- *Needs your decision.* **There is no service worker.** Chrome and Safari install the app from the manifest alone, so nothing is cached: no stale schedule, no stale sign-in page, and a new deploy shows on the next launch.
- *Needs your decision.* **Icons are the app's own mark.** They are drawn from `public/icon.svg` by `node scripts/icons.ts`. A business cannot upload its own icon yet. The manifest takes the business name from Settings and the app's light page colour; there is no business colour setting to take.

## 8. Known limits

### From B12, import and setup

- *Verified locally.* **Each import request is small.** 40 rows per request; one request writes at most 40 shifts, each a row and three index entries, plus its few weeks and one audit record: about 170 row writes against D1's 100,000 a day and the plan's rule of 500 per request. Every statement binds one JSON value, so none nears D1's 100 bound values, and each request makes two or three D1 round trips. A year of 1,500 rows is 38 preview requests and 38 import requests, about a second each way locally.
- *Unverified until deployed.* **CPU time per import request.** `npm run perf -- import` shows the whole file well inside its wall-clock rule (see the B12 report for five runs), but the runtime process's CPU, read around windows of requests, swings from about 1 to 20 ms per request on this machine between windows of identical work, because it counts the local database's own writes and whatever else the machine is running. The probe reports it without failing. The import's own JavaScript for a part of 80 rows (reading, matching and checking conflicts), timed alone in Node, is about 1 ms; a part is now 40 rows. The real figure is read by `npm run rehearse -- <address> --watch 5` while an import runs.
- *Verified locally.* **A double booking between rows in different parts of a file** is shown by the page, which compares the parts with the same `findConflicts` the Worker uses; each part is also checked against the app when it is imported, so the second shift of such a pair is flagged in the audit record.
- *Verified locally.* **The audit record counts the shifts planned in that part.** If two imports of the same file ran at the same moment, one record could count shifts the other stored first; the shifts themselves are never doubled.
- *Unverified until deployed.* **A Resync after an import sends the last four weeks of imported history to calendars**, because Resync re-sends every published shift from 28 days ago. Imports themselves never queue history.
- *Verified locally.* **A file whose dates have no year and that crosses New Year** must be split or given years; the importer applies one year to every such date.

### From B1, scaffold, database and app shell

- *Verified locally.* `wrangler deploy --dry-run` prints the `DB` binding and the assets but not the cron. The automated check reads the cron from the config file the dry run reports using.
- *Unverified until deployed.* The first-load time, about 0.1 s, is measured over loopback with no network delay. It shows the app's own work only. B12 measures the real deployment.
- *Verified locally.* Until sign-in lands in B2, the shell shows every section to everyone.

### From B2, sign-in, people, invites and the setup wizard

- *Unverified until deployed.* `npm run perf -- auth` cannot read the CPU time Cloudflare would bill, because the local runtime does not report it per request. It reads the runtime process's CPU clock around 300 identical requests and divides. That counts the runtime's own HTTP and database work too, so it is an upper bound: about 4 ms per request on this machine against the 8 ms rule. The whole request, waits included, takes about 15 ms locally, which is disk and loopback time and not CPU. B12 reads real CPU time from the deployed Worker.
- *Verified locally.* No route belongs to a module yet, so "its route returns 404" is proven for a module-gated route inside the Worker tests and for the handbook page in the browser. The roles test will cover each real module route as soon as a phase declares one.
- *Verified locally.* Locations cannot be reordered, and an archived location comes back by opening it and pressing Restore.
- *Verified locally.* A person cannot change their own display name yet. A manager or an owner can.

### From B3, the schedule

- *Unverified until deployed.* `npm run perf -- week` reads CPU time the way the auth probe does, from the local runtime's process clock, so it is an upper bound and it moves with whatever else the machine is doing. On this machine, with another build running beside it, three runs read 6.2, 7.7 and 8.7 ms per request against the 8 ms rule, and in the same conditions `/api/health`, which does almost nothing, read between 5.5 and 9.4 ms. The probe now prints that floor next to its result. The week route's own share is too small to separate from it locally. B12 reads the real CPU time from the deployed Worker. The grid itself is on screen about 17 ms after the response, against a 300 ms rule.
- *Verified locally.* Changing the day the week starts on, in Settings, after weeks have been scheduled leaves the old weeks stored under their old first day. Their shifts still count for hours and still show in "My shifts", but the team view will not line them up. Set the week start before the first schedule is built.
- *Verified locally.* Two managers who copy last week into the same empty week in the same instant could both succeed and double the shifts. The second press is refused in every ordinary case, because the week is no longer empty.
- *Verified locally.* A shift is stored once, on its start date. The team view does not repeat an overnight shift on the following day.
- *Verified locally.* Dragging works with a mouse or a pen. On a touch laptop, a finger scrolls the page, and a shift moves through the editor.

### From B4, availability, time off and conflict warnings

- *Verified locally.* **Tell people about an answer yourself for now.** The app sends no email or push message. A person sees the answer when they open Time off. A manager who cancels approved time off is reminded of this in the confirmation.
- *Verified locally.* A manager cannot enter time off on someone's behalf. The person asks from their own account.
- *Verified locally.* Two managers who save overlapping shifts for one person in the same instant can both get through without a warning. Both shifts are marked the next time anyone opens the week.
- *Verified locally.* Changing a note on a shift that is already in conflict asks "Save anyway" again.
- *Verified locally.* The time-off and availability pages have no place in the navigation of their own. Both live under Time off.

### From B5, shift trades and cover

- *Verified locally.* **Tell people about an answer yourself for now.** The app sends no email or push message. The offer, the acceptance and the manager's answer show on each person's Trades page under My trades, and the Trades entry in the navigation counts the offers a person can take and, for a manager, the trades waiting for them.
- *Verified locally.* Only shifts on a published week can be offered, because staff never see a draft.
- *Verified locally.* A person on two open offers for overlapping shifts can take both. The second approval then shows the manager the double booking before it goes through.

### From B6, Google Calendar sync

- *Verified locally.* **A run that crashes just after Google makes a calendar, before the app stores its id, leaves one empty, unshared calendar** in the account. Google gives no way to choose a calendar's id, so this cannot be made idempotent; it needs a crash at that exact moment.
- *Verified locally.* **The local CPU figures are noisy.** On this machine `/api/health` alone measured between 2 and 11 ms during the runs. The paired measurement of the outbox row is within noise of zero; the absolute save figures sit near the 8 ms line in both states.

### From B7, hours

- *Verified locally.* `npm run perf -- hours` reads CPU time from the local runtime's process clock, as the week probe does, so it is an upper bound that moves with the machine's load. See the B7 report for the runs. Most of the route's own cost was turning each shift's clock times into real instants, about 3.4 ms for 200 shifts. Days with no daylight saving change now skip that step, which brings the arithmetic to about 0.05 ms for 200 shifts, measured in Node.
- *Verified locally.* A period with more than 5,000 published shifts at the chosen locations is refused with a message to choose one location, on the page and for the CSV. It is never cut short. A small business works far below it.
- *Verified locally.* Clock in and clock out do not exist yet. When they arrive, the report reads actual times in place of scheduled ones in `hoursReport` in `src/worker/schedule/hours.ts`.

### From B8, tasks and opening and closing checklists

- *Verified locally.* `npm run perf -- today` reads CPU time the way the week probe does, from the local runtime's process clock, with other builders running on the same machine. Four runs read 6.2, 3.8, 6.5 and 5.2 ms per request against the 8 ms rule, while `/api/health`, which does almost nothing, read 2.7, 4.8, 3.1 and 3.0 ms in the same runs. The route's own share cannot be separated locally. The tick shows within one or two frames: the slowest of twelve read 17.8, 18.6, 17.8 and 32.1 ms in those runs, against the 100 ms rule.
- *Verified locally.* A closing checklist worked after midnight belongs to the day it started. Staff on an overnight shift cannot tick the previous day's closing list after midnight, because that is a past day for them; a manager can.
- *Verified locally.* The reorder list does not scroll its container while dragging. Eight to twenty steps fit in the editor; a much longer checklist is reordered with the keyboard or by dragging in two steps.

### From B9, the shift log

- *Verified locally.* The trend reads one field at a time, up to 366 days. There is no export to a spreadsheet yet.
- *Verified locally.* A value typed on Today saves when the person leaves the field. One typed and then lost to a closed page is not kept, unlike a checklist tick.

### From B10, announcements and the handbook

- *Unverified until deployed.* `npm run perf -- comms` reads runtime CPU the way the auth probe does, so it is an upper bound and noisy on a busy machine. On this machine, while another builder ran checks, the announcements list read about 6 ms per request against the 8 ms rule. The smallest signed-in request, `/api/workplace`, read the same, so most of that figure is the local runtime's own work. B12 reads real CPU time from the deployed Worker.
- *Verified locally.* Handbook pages keep no history. The audit trail records who changed a page and when, but not the old text.
- *Verified locally.* Migration `0009_comms.sql` lands before 0003 to 0008, which other phases own. Wrangler applies whichever migrations a database is missing in name order, checked on this machine, so the gap causes no problem.

### From B11, shared store devices and installing to a home screen

- *Verified locally.* The browser tests cannot install the app, show a notch or wait out a real minute. They check the manifest, the meta tags, the layout with notch-sized safe areas supplied by the test, and a PIN entry whose time is moved into the past.
- *Verified locally.* A device shows today only. A closing shift that runs past midnight finishes yesterday's checklist from a person's own phone, not from the tablet.
- *Verified locally.* A tick on the tablet with nobody acting asks for the PIN first and shows as ticked once it is entered; closing the prompt leaves the row as it was.
- *Verified locally.* Text typed into a log field and left there, unsaved, for a whole minute without another key is lost when the turn ends, as it would be if the page were closed. Only changes already committed by leaving the field are counted in the device bar's notice.

## 9. Things only a real device or a real Google account can confirm

### From B12, import and setup

- *Unverified until deployed.* **The Deploy to Cloudflare button end to end** on a fresh account: database, migrations, secret prompts, cron and pages. Record every step it shows in [deploy.md](deploy.md).
- *Unverified until deployed.* **`npm run setup` end to end** on a fresh account, and a second run that changes nothing.
- *Unverified until deployed.* **The real CPU time** of the week read, a shift save, approving a trade, Today, the log trend, a PIN unlock and a scheduled run, from `npm run rehearse`. Every local measure is an upper bound from the runtime process.
- *Unverified until deployed.* **The import page on a real phone**: choosing a file from the phone's files, and the wide tables scrolling inside their boxes under a thumb.

### From B1, scaffold, database and app shell

- *Unverified until deployed.* **Check the shell on a real phone.** The phone tests run in an emulated 390 by 844 Chromium with touch. They prove the layout, the safe-area padding and the sheet drag. They cannot prove how a tap, a scroll bounce or the on-screen keyboard feels. Run `npm run dev -- --host`, open the address on a phone on the same network, and look at Today, More, and the sheet on `/dev/ui`.

### From B2, sign-in, people, invites and the setup wizard

- *Unverified until deployed.* **Try the wizard on a real phone.** The tests prove that no step scrolls sideways, that every input has 16 px text so iOS will not zoom, and that the Continue button stays on screen. They cannot prove how the native time and date pickers feel. Run `npm run dev -- --host`, open the address on a phone, sign in as `owner@example.com` without seeding first, and walk the five steps.

### From B3, the schedule

- *Unverified until deployed.* **Try the schedule on a real phone.** The phone tests run in an emulated 390 by 844 Chromium. They prove that the day list has no sideways scroll, that every day and shift is a target of 44 px or more, and that the editor sheet follows a drag and closes on a swipe down. They cannot prove how the sheet feels under a thumb or how the native time picker behaves. Run `npm run seed`, then `npm run dev -- --host`, open the address on a phone, sign in as `manager@example.com`, and add, edit and remove a shift.
- *Unverified until deployed.* **Try dragging on a real laptop.** Drag a shift to another day and to another person. The tests drive the same pointer events, and cannot judge whether the motion feels right.

### From B4, availability, time off and conflict warnings

- *Unverified until deployed.* **Try the request form and the availability editor on a real phone.** The phone tests run in an emulated 390 by 844 Chromium. They prove that the date fields are native date inputs with 16 px text and a 44 px height, that nothing scrolls sideways, and that a week of availability saves. They cannot show how the phone's own date and time pickers feel. Run `npm run seed`, then `npm run dev -- --host`, open the address on a phone, sign in as `staff1@example.com`, and open Time off.

### From B5, shift trades and cover

- *Unverified until deployed.* **Offer and take a shift on two real phones.** The phone tests run in an emulated 390 by 844 Chromium with two separate browser sessions. They prove that offering is one tap on Offer and one on Offer shift, that taking is one tap on Take shift, and that both buttons are 44 px tall. They cannot show how it feels in the hand. Run `npm run seed`, then `npm run dev -- --host`, sign in as `staff1@example.com` on one phone and `staff2@example.com` on another, offer a shift from Schedule, My shifts, and take it from Trades.

### From B6, Google Calendar sync

- *Unverified until deployed.* **Expect the "Google hasn't verified this app" screen** when the owner connects. The two calendar scopes are sensitive, so an unverified private app shows it once; the owner clicks Advanced and continues. Verification by Google is not needed for one business's own team. Sign-in for staff asks only for `openid email` and shows no such screen.
- *Unverified until deployed.* **Check against a real Google account**, which no test here can reach. With a test business: connect, publish a week, and confirm on a phone that each person gets the share email and sees their shifts at the right local times, including a shift past midnight. Edit, move, reassign and delete a shift, and approve a trade, and watch each reach the calendar within a minute or two. Delete one person's calendar in Google Calendar and press Resync. Remove the app at myaccount.google.com/permissions and confirm the card asks to reconnect, then reconnect and see the waiting changes arrive. Disconnect and confirm the app disappears from the account's permissions.
- *Unverified until deployed.* **Confirm three Google behaviours the fake only imitates**: that an event deleted by the app and inserted again with the same id answers 409 and comes back with an update (it does in Google's documentation); that a calendar the account cannot find answers 404 or 410, which the app treats as gone and makes again, while any 403 that is not a rate limit is treated as a missing permission and shown to the owner; and that revoking one token withdraws all of the app's access to that account, which is why connecting the same account again does not revoke its old token.

### From B7, hours

- *Unverified until deployed.* **Open the CSV in your own spreadsheet.** The tests read the file byte for byte: a UTF-8 byte order mark, one row per shift, one total row per person, and totals equal to the page. They cannot open it in Excel, Numbers or Google Sheets. Export a period from the Hours page as a manager and check that names with accents look right and that the Hours column adds up to each Total row.
- *Unverified until deployed.* **Look at the hours page on a real phone.** The phone tests prove there is no sideways scroll and that each person's card opens to their shifts. They cannot judge how the cards feel under a thumb.

### From B8, tasks and opening and closing checklists

- *Unverified until deployed.* **Tick a checklist on a real phone and on the shop tablet.** The phone tests run in an emulated 390 by 844 Chromium. They prove that every row is a target of 44 px or more, that a tick shows within a frame even when the server takes a second and a half to answer, and that a tick made offline is sent again on reconnect. They cannot prove how the tick feels under a thumb. Run `npm run seed`, then `npm run dev -- --host`, sign in as `staff1@example.com` on a phone on a day the demo gives Teo a shift, and tick the Opening checklist.
- *Unverified until deployed.* **Watch a real day turn over.** The cron ticks every minute on Cloudflare; the day's checklists, recurring tasks, lapsed trades and expired sessions are handled on every fifth minute. The tests trigger it through the local runtime at chosen instants. On the first deployed night, open Today just after midnight in the business's time zone and check that the new day's checklists are there.

### From B9, the shift log

- *Unverified until deployed.* **Fill in a log on a real phone.** The phone tests run in an emulated 390 by 844 Chromium. They prove the number field asks for the decimal keypad (`inputmode="decimal"`), inputs are 16 px on a touch screen so the page does not zoom, the add-time button is at least 44 px tall, and five taps list five times in order on the business clock. Check on an iPhone and an Android phone that the keypad is the numeric one and that the page does not zoom.

### From B10, announcements and the handbook

- *Unverified until deployed.* **Try reordering and reading on a real phone.** The browser tests drag a handbook page with an emulated pointer on a 390 by 844 screen, tap the in-page contents list and check that text stays at 16 px or more. They cannot prove how the drag handle feels under a thumb, or how the page scrolls while dragging near the screen edge. Open the handbook on a phone as a manager, press Reorder and drag a page by its handle.

### From B11, shared store devices and installing to a home screen

- *Unverified until deployed.* **Try it on real hardware before you rely on it.** Emulated browsers cannot show the notch, the home indicator, the status bar colour or how the install feels. Run through the checklist below on one iPhone, one Android phone and the shop's tablet.
1. *Unverified until deployed.* iPhone, Safari: open the app, tap Share, then Add to Home Screen. The icon is the app mark and the name under it is the business name. Opened from the home screen there is no address bar, the status bar sits over the app's own header colour in light and dark mode, nothing is under the notch or the Dynamic Island, and the tab bar clears the home indicator.
2. *Unverified until deployed.* Android, Chrome: the account sheet offers Install the app. After installing, the app opens standalone, the splash screen shows the business name, and the title bar uses the page colour. Check the icon in a round and a squircle launcher mask.
3. *Unverified until deployed.* Tablet at the counter, portrait and landscape: enrol it, reload, close the browser and reopen it the next day; it is still the shared device. Tick something: the name list and the keypad appear, the on-screen keyboard does not, the keys are easy to hit, and the tick lands under the person who entered the PIN. Tap Done and tick again: it asks again. Leave it a minute after a PIN entry: it asks again.
4. *Unverified until deployed.* From your phone, remove the tablet under Devices. The tablet's next tap sends it to the sign-in page, signed out completely.
5. *Unverified until deployed.* A new deploy: open the installed app after a deploy. It shows the new version on the next launch without a manual refresh, because nothing is cached by a service worker.

