# Backroom first release plan

> This is the historical build plan. [architecture.md](architecture.md) and [handoff.md](handoff.md) describe the app as built.

This plan builds the first release of Backroom, a staff operations app that a small business deploys to its own Cloudflare account.
It is for the owner who wants to stop running the shop from a spreadsheet, and for the next business that sets it up.
The rule is that nothing about one business lives in the code, and every setup step is repeatable.
The scope is in `docs/features.md` and the design is in `docs/architecture.md`.
The PRs run in this order. B1, B2, B3, B4, B5, B6, B7, B8, B9, B10, B11, B12.

## How to read this

One box is one unit of work. Every box names the evidence that checks it. A nested box is a sub-step of the box above it. Check a box only when its evidence exists, a file, a log line, a screenshot, a test run, or a SHA. The body is a how-to. The appendices explain and record.

The program runs `playbooks/autopilot-full.md` from the pstack plugin at `~/.claude/plugins/cache/cursor-plugins/pstack/0.15.36/skills/poteto-mode/`. The owner of each PR merges it after the root's clean verdict. Every PR except B12 changes an interaction, so B1 to B11 stop at merge-ready and wait for the operator. The deploy rehearsal on a real Cloudflare account and the real Google connection in B6 and B12 are the operator's items.

Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

## Program checklist

### Arm the program

- [ ] State the protocol and this plan to the operator, then stop. Start execution only on the operator's explicit go.
- [ ] Confirm the operator prerequisite before B1. A GitHub repository exists as `origin`, and the operator has said whether it is public yet.
- [ ] Read these from trunk at program start. Re-read them at every tick.
  - [ ] `git show origin/main:docs/plan.md`
  - [ ] `git show origin/main:docs/architecture.md`
  - [ ] `git show origin/main:docs/features.md`
- [ ] Read these from the plugin folder at program start. Re-read them at every tick.
  - [ ] `~/.claude/plugins/cache/cursor-plugins/pstack/0.15.36/skills/poteto-mode/playbooks/autopilot-full.md`
  - [ ] `~/.claude/plugins/cache/cursor-plugins/pstack/0.15.36/skills/swarm/SKILL.md`
  - [ ] `~/.claude/plugins/cache/cursor-plugins/pstack/0.15.36/skills/poteto-mode/playbooks/opening-a-pr.md`
  - [ ] `~/.claude/plugins/cache/cursor-plugins/pstack/0.15.36/skills/poteto-mode/playbooks/shipping.md`
- [ ] On the operator's go, arm the audit tick as `/loop 1h` with the tick prompt below. Never leave the cadence to memory.
- [ ] Use this tick prompt, verbatim. "Re-read the execution playbook from trunk. Audit the operation against it and fix drift in this tick. Probe every active lane and judge progress by side effects only. Stand down a stuck lane and dispatch its replacement now. Then post a short status message to the operator in chat only when the audit found a tracked change that no earlier status message reported, such as a PR opened, a code-ready head, a round launched or closed, a verdict, a merge, a stuck agent and the action taken, a blocker added or cleared, or a decision only the operator can make. Name every such change and nothing else. Do not repeat a table, the merged list, or an unchanged blocker. If the audit found none, end the turn with no reply text. Either way, log this tick's row in your decision trail. The row names the items reported, or none."
- [ ] On the operator's hold or stand-down, send every owner a zero-writes order at once.

### Spawn owners

- [ ] Spawn one owner per PR with the full lifecycle the execution playbook names.
- [ ] Follow this dependency graph. Start dependent work only after its parent merges.
  - [ ] B1 is first and branches from `main`.
  - [ ] B2 after B1.
  - [ ] B3 and B10 after B2. They are independent of each other.
  - [ ] B4, B7 and B8 after B3. They are independent of each other.
  - [ ] B5 after B4. B6 after B5.
  - [ ] B9 and B11 after B8. They are independent of each other.
  - [ ] B12 after B6, B7, B9, B10 and B11.
- [ ] Hold the file boundaries. Each PR touches only the files in its Files block, plus `src/app/shell/nav.ts`, `src/worker/index.ts` and `scripts/seed.ts` to register its pages, routes and seed data.
- [ ] Hold the migration order. A PR that merges after a sibling renumbers its migration file to follow the sibling's.
- [ ] Hold the data rule. No commit contains a real person's name, email, phone number or a real business's records. Fixtures use invented people.
- [ ] Hold the review gate. B1 to B11 change an interaction. They wait for the operator's review in chat with screenshots and a video before merge.

### PR mechanics, for every PR

- [ ] Resolve the forge once. Default to `gh`. Never require `gt`.
- [ ] Open the PR ready, never draft, with `gh pr create --base main`.
- [ ] Run `npm run lint` and `npm run typecheck` once before the PR-facing push. Push with hooks on.
- [ ] Run `/deslop` before each commit and `/no-comments` before review. If the `cursor-team-kit` plugin is absent, apply the unslop and no-comments rules by hand and say so in the PR.
- [ ] Load the `ui-ux-pro-max`, `apple-design` and `modern-web-guidance` skills before writing any page, and the `mobile-native` skill before any phone layout.
- [ ] Triage every review comment on its merits. Fix it, dismiss it with a concrete reason, or ask.
- [ ] Rebase onto current trunk before the code-ready report. Rebase again only at merge prep, on a conflict with trunk, or on a CI failure that comes from a change on trunk.

### Verdict and merge, for every PR

- [ ] A full swarm runs once, at the code-ready head. Another full swarm runs only for new behavior, a redesign, or a large new diff. A rebase, a conflict resolution or a minor fix gets a single verifier at the new head.
- [ ] The full swarm has one gates lane, the ten live lanes from the PR's live block, the perf lane from its perf block, and two audit lanes that read the diff and distrust the PR body.
- [ ] Judge every finding by the execution playbook's blocking rule. The verdict is clean when none blocks. A failure on trunk behavior in a regression lane is recorded against trunk and does not block the PR.
- [ ] The owner squash-merges its own PR after the clean verdict at the exact head SHA and, for B1 to B11, after the operator's go.

### Boot recipe, for every live lane

Each live lane runs in its own git worktree at the PR head. Drive the browser through the `playwright-cli` skill.

- [ ] `git fetch origin <head-branch> && git checkout <head SHA>`.
- [ ] `npm ci && npm run db:migrate:local && npm run seed -- --fixture demo`.
- [ ] Start the fake Google server with `npm run fake-google -- --port <5000 + lane>`.
- [ ] Start the app with `npm run dev -- --port <4000 + lane>` and wait for `/api/health` to return 200.
- [ ] Sign in through the fake Google page as a seeded owner, manager or staff account. Deliver every input through the browser, except where a lane names an API call.
- [ ] Read-only diagnostics are `npx wrangler d1 execute DB --local --command` with a `SELECT`, and the fake's `/_state` endpoint.
- [ ] Save every screenshot to `/tmp/swarm-<pr-id>/worker-<n>/<slug>.png` and return the paths with the report.

## Scaffold the Worker, the database and the app shell (B1)

**Depends on.** None.

**Files.**

- [ ] Create `package.json`, `wrangler.jsonc`, `tsconfig.json`, `vite.config.ts` and `.dev.vars.example`.
- [ ] Create `migrations/0001_core.sql`.
- [ ] Create `src/worker/index.ts` and `src/worker/db/schema.ts`.
- [ ] Create `src/app/main.tsx`, `src/app/shell/AppShell.tsx` and `src/app/styles/tokens.css`.
- [ ] Create `.github/workflows/ci.yml`.
- [ ] Create `scripts/fake-google.ts` and `scripts/seed.ts`.
- [ ] Edit `README.md`.

**Build.**

- [ ] Declare the D1 binding `DB` with a name and no id, the assets block and the five-minute cron in `wrangler.jsonc`.
- [ ] Write the `deploy` script as `npm run db:migrate && wrangler deploy` in `package.json`, with secret descriptions under `cloudflare.bindings`.
- [ ] Create the `business`, `location`, `location_hours`, `person`, `session` and `audit_event` tables in `migrations/0001_core.sql`.
- [ ] Serve `GET /api/health` from `src/worker/index.ts`. It returns the migration count.
- [ ] Build `AppShell` with a sidebar from 900 px wide and a bottom tab bar below that, after loading the four UI skills named in Appendix D.
- [ ] Define colour, type, spacing and motion tokens for light and dark in `tokens.css`.
- [ ] Add the Deploy to Cloudflare button and the local run steps to `README.md`.
- [ ] Run lint, typecheck, tests and build in `ci.yml`.

**You see.**

- [ ] `npm run dev` prints a local URL and `/api/health` returns `{"ok":true,"migrations":1}`.
- [ ] The shell shows a sidebar on a laptop and a tab bar on a phone, with placeholder pages.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] `test/health.test.ts` gains a case that the health route reports the applied migrations. Run `npm test -- health`.
- [ ] `test/schema.test.ts` gains a case that every migration applies to an empty D1. Run `npm test -- schema`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `inherit-parent` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Trunk is a repo with docs only, so record that. Gate that a fresh clone reaches a rendered shell with `npm ci && npm run db:migrate:local && npm run dev`. Save `fresh-clone.png`. Pass when the shell renders and the console has no error.
- [ ] Lane 2. Laptop 1440x900. Load `/`. Save `shell-laptop.png`. Pass when the sidebar lists every enabled section and no content overflows.
- [ ] Lane 3. Phone 390x844. Load `/`. Save `shell-phone.png`. Pass when the tab bar sits above the home indicator area and no horizontal scroll exists.
- [ ] Lane 4. Dark mode on both sizes. Save `shell-dark.png`. Pass when every text pair meets a 4.5 to 1 contrast ratio.
- [ ] Lane 5. Keyboard only. Tab through the shell. Save `shell-focus.png`. Pass when every control shows a visible focus ring in a logical order.
- [ ] Lane 6. Deep link. Load `/schedule` directly, then reload. Save `deeplink.png`. Pass when the page renders both times and `/api/nope` returns JSON with status 404.
- [ ] Lane 7. Reduced motion. Emulate the preference and switch pages. Save `reduced-motion.png`. Pass when no transition runs longer than 1 ms.
- [ ] Lane 8. Resize from 1440 to 390 px wide. Save `resize.png`. Pass when navigation switches from sidebar to tab bar at 900 px with no layout jump.
- [ ] Lane 9. Fresh database. Delete `.wrangler/state` and run the migrate script twice. Save `migrate-twice.png`. Pass when the second run applies nothing and exits 0.
- [ ] Lane 10. Production build. Run `npm run build && npx wrangler deploy --dry-run`. Save `dry-run.png`. Pass when the dry run lists the `DB` binding, the assets and the cron.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. First load of the shell on a cold local Worker, and the size of the built JavaScript.
- [ ] Probe. Run `npm run perf -- shell` ten times. Trunk has no app, so only the head produces the metric.
- [ ] Baseline. Record that trunk has no shell and therefore no baseline value.
- [ ] Rule. Fail when the gzipped JavaScript exceeds 180 kB or the median first load exceeds 1.5 s.

**Review gate.** The operator reviews before merge.

- [ ] Copy the lane 2 and lane 3 screenshots into `docs/review/b1-review-laptop.png` and `docs/review/b1-review-phone.png`.
- [ ] Record a 30 to 60 second video of the change on a lane worktree. Save it as `docs/review/b1-review.mp4`.
- [ ] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's go.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Review comments triaged.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The owner squash-merges its own PR.

## Add sign-in, people, invites and the setup wizard (B2)

**Depends on.** B1.

**Files.**

- [ ] Create `migrations/0002_identity.sql`.
- [ ] Create `src/worker/auth/google.ts`, `src/worker/auth/session.ts` and `src/worker/auth/guard.ts`.
- [ ] Create `src/worker/routes/setup.ts`, `src/worker/routes/people.ts` and `src/worker/routes/settings.ts`.
- [ ] Create `src/app/pages/Setup/`, `src/app/pages/People/` and `src/app/pages/Settings/`.
- [ ] Edit `scripts/fake-google.ts`.

**Build.**

- [ ] Implement the Google code exchange in `google.ts`, with the base URL read from `GOOGLE_API_BASE` so the fake can stand in.
- [ ] Implement `requireRole` in `guard.ts` as the one place that checks a role.
- [ ] Refuse setup to any account other than `OWNER_EMAIL` in `setup.ts`.
- [ ] Build the wizard steps for business name, time zone, week start, pay period, locations, opening hours and modules.
- [ ] Build invites in `people.ts`. An invite is a `person` row in the invited state.
- [ ] Build the settings pages so every wizard answer can be changed later.
- [ ] Add `shift_template` and `special_day` tables and their settings pages.

**You see.**

- [ ] A fresh deployment shows the wizard to the owner and a refusal page to anyone else.
- [ ] After setup, an invited person signs in and sees the staff navigation only.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] `test/auth.test.ts` gains cases for owner-only setup, unknown email refusal and session expiry. Run `npm test -- auth`.
- [ ] `test/roles.test.ts` gains a table of every route against every role. Run `npm test -- roles`.
- [ ] `test/settings.test.ts` gains a case that module switches hide the module's routes. Run `npm test -- settings`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `inherit-parent` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Trunk has the shell and no sign-in, so record that. Gate that a signed-out visit to `/schedule` lands on the sign-in page. Save `signed-out.png`. Pass when no app data is in the response.
- [ ] Lane 2. Laptop 1440x900. Complete the wizard as the owner with two locations. Save `wizard-done.png`. Pass when the home page shows the business name and both locations.
- [ ] Lane 3. Phone 390x844. Complete the wizard. Save `wizard-phone.png`. Pass when every step fits without horizontal scroll and inputs do not zoom the page.
- [ ] Lane 4. Sign in as an account that is not `OWNER_EMAIL` before setup. Save `not-owner.png`. Pass when setup is refused and no row is written.
- [ ] Lane 5. Invite a staff member, then sign in as them. Save `staff-nav.png`. Pass when manager pages are absent and their API routes return 403.
- [ ] Lane 6. Sign in with an email that was never invited. Save `unknown-email.png`. Pass when a clear refusal shows and no session cookie is set.
- [ ] Lane 7. Turn off the handbook module. Save `module-off.png`. Pass when the nav entry disappears and its route returns 404.
- [ ] Lane 8. Remove a person who is signed in on a second browser. Save `removed.png`. Pass when their next request returns 401.
- [ ] Lane 9. Change the time zone and week start in settings. Save `settings-change.png`. Pass when the home page reflects both after reload.
- [ ] Lane 10. Submit the wizard with an empty name and a closing time before opening. Save `wizard-errors.png`. Pass when each field shows its own message and focus moves to the first error.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. CPU time of the sign-in callback and of an authenticated API request.
- [ ] Probe. Run `npm run perf -- auth` ten times. Trunk has no sign-in, so only the head produces the metric.
- [ ] Baseline. Record that trunk has no sign-in and therefore no baseline value.
- [ ] Rule. Fail when the median CPU time of either request exceeds 8 ms, which leaves margin under the 10 ms free plan limit.

**Review gate.** The operator reviews before merge.

- [ ] Copy the lane 2 and lane 3 screenshots into `docs/review/b2-review-laptop.png` and `docs/review/b2-review-phone.png`.
- [ ] Record a 30 to 60 second video of the change on a lane worktree. Save it as `docs/review/b2-review.mp4`.
- [ ] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's go.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Review comments triaged.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The owner squash-merges its own PR.

## Build and publish the schedule (B3)

**Depends on.** B2.

**Files.**

- [ ] Create `migrations/0003_schedule.sql`.
- [ ] Create `src/worker/schedule/hours.ts`, `src/worker/schedule/week.ts` and `src/worker/routes/schedule.ts`.
- [ ] Create `src/app/pages/Schedule/WeekGrid.tsx`, `DayList.tsx`, `ShiftEditor.tsx` and `MyShifts.tsx`.

**Build.**

- [ ] Create the `schedule_week` and `shift` tables.
- [ ] Implement `shiftMinutes` in `hours.ts`, which handles a shift that ends after midnight.
- [ ] Implement the draft to published transition in `week.ts`.
- [ ] Build the week grid for laptops with shift templates, drag to move and copy last week.
- [ ] Build the day list for phones with the same editor in a sheet.
- [ ] Build `MyShifts` and the who-is-working view for staff.
- [ ] Show special days in the grid with their label and hours.

**You see.**

- [ ] A manager fills a week from templates, publishes it, and each person sees their shifts.
- [ ] Staff see nothing from a draft week.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] `test/hours.test.ts` gains cases for quarter hours, midnight crossing and zero length. Run `npm test -- hours`.
- [ ] `test/week.test.ts` gains cases that staff cannot read drafts and that publishing is idempotent. Run `npm test -- week`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `inherit-parent` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Trunk has no schedule, so record that. Gate that a manager builds and publishes a seven-day week for four people. Save `week-published.png`. Pass when totals per person match the sum of their shifts.
- [ ] Lane 2. Laptop 1440x900. Add a shift from a template by clicking an empty cell. Save `add-shift.png`. Pass when the shift appears with calculated hours and no page reload.
- [ ] Lane 3. Phone 390x844. Add and edit a shift in the sheet editor. Save `sheet-editor.png`. Pass when the sheet follows the finger, dismisses on swipe down and saves the change.
- [ ] Lane 4. Copy last week into an empty week. Save `copy-week.png`. Pass when every shift copies and the week stays a draft.
- [ ] Lane 5. Sign in as staff during a draft week. Save `draft-hidden.png`. Pass when the staff views and the API show no draft shift.
- [ ] Lane 6. Enter a shift from 18.00 to 01.00. Save `overnight.png`. Pass when hours read 7 and the shift shows on its start date.
- [ ] Lane 7. Edit a published shift's end time. Save `edit-published.png`. Pass when the person's weekly total changes at once.
- [ ] Lane 8. Open a week that contains a closure and a holiday-hours day. Save `special-days.png`. Pass when both days show their label and the closure accepts no shift.
- [ ] Lane 9. Two managers edit the same shift in two browsers. Save `conflict.png`. Pass when the second save is refused with a prompt to reload and no edit is lost silently.
- [ ] Lane 10. Screen reader pass on the grid with the accessibility tree. Save `grid-a11y.png`. Pass when every shift cell exposes person, day, times and hours.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. Time to load a published week with 40 shifts, and CPU time of the week API.
- [ ] Probe. Run `npm run perf -- week` ten times against seeded data. Trunk has no schedule, so only the head produces the metric.
- [ ] Baseline. Record that trunk has no schedule and therefore no baseline value.
- [ ] Rule. Fail when the week API median CPU time exceeds 8 ms or the grid takes longer than 300 ms to render after the response.

**Review gate.** The operator reviews before merge.

- [ ] Copy the lane 2 and lane 3 screenshots into `docs/review/b3-review-laptop.png` and `docs/review/b3-review-phone.png`.
- [ ] Record a 30 to 60 second video of the change on a lane worktree. Save it as `docs/review/b3-review.mp4`.
- [ ] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's go.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Review comments triaged.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The owner squash-merges its own PR.

## Add availability, time off and conflict checks (B4)

**Depends on.** B3.

**Files.**

- [ ] Create `migrations/0004_availability.sql`.
- [ ] Create `src/worker/schedule/conflicts.ts` and `src/worker/schedule/timeoff.ts`.
- [ ] Create `src/worker/routes/timeoff.ts` and `src/worker/routes/availability.ts`.
- [ ] Create `src/app/pages/TimeOff/` and `src/app/pages/Availability/`.
- [ ] Edit `src/app/pages/Schedule/WeekGrid.tsx` and `ShiftEditor.tsx`.

**Build.**

- [ ] Create the `availability_rule` and `time_off` tables.
- [ ] Implement the time-off state machine in `timeoff.ts`.
- [ ] Implement `findConflicts` in `conflicts.ts` as a pure function over shifts, rules and approved time off.
- [ ] Show conflicts in the grid and in the editor as warnings a manager may override.
- [ ] Build the request form for staff and the approval queue for managers.
- [ ] Build the weekly availability editor.

**You see.**

- [ ] A shift placed on approved time off shows a warning that names the reason.
- [ ] A staff member requests days off and sees the decision.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] `test/conflicts.test.ts` gains a table of double booking, time off, availability and overnight overlap. Run `npm test -- conflicts`.
- [ ] `test/timeoff.test.ts` gains every legal and illegal transition. Run `npm test -- timeoff`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `inherit-parent` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Run the publish scenario from B3 at trunk and head. Save `publish-regression.png`. Pass when totals match on both and the head adds no warning to a clean week.
- [ ] Lane 2. Laptop 1440x900. Request three days off as staff, approve as manager. Save `approved.png`. Pass when the days show as blocked in the grid.
- [ ] Lane 3. Phone 390x844. Request time off. Save `request-phone.png`. Pass when the native date inputs open and the request lists as pending.
- [ ] Lane 4. Assign a shift on an approved day off. Save `timeoff-conflict.png`. Pass when the warning names the person and the dates and the save still needs a confirm.
- [ ] Lane 5. Assign two overlapping shifts to one person. Save `double-book.png`. Pass when the second save is flagged.
- [ ] Lane 6. Set a person unavailable on Mondays, then assign a Monday shift. Save `availability-conflict.png`. Pass when the warning cites the rule.
- [ ] Lane 7. Decline a request with a note. Save `declined.png`. Pass when the requester sees the note.
- [ ] Lane 8. Cancel an approved request as the requester. Save `cancelled.png`. Pass when the block leaves the grid.
- [ ] Lane 9. Approve time off that overlaps an already published shift. Save `approve-over-shift.png`. Pass when the manager is told which shift is affected.
- [ ] Lane 10. Staff tries to approve their own request through the API. Save `self-approve.png`. Pass when the response is 403.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. CPU time of the week API with conflict checks for 40 shifts, 10 people and 20 time-off rows.
- [ ] Probe. Run `npm run perf -- week` ten times at trunk and at the head, interleaved.
- [ ] Baseline. Record the trunk median first.
- [ ] Rule. Fail when the head median exceeds the trunk median by more than 2 ms or exceeds 8 ms.

**Review gate.** The operator reviews before merge.

- [ ] Copy the lane 2 and lane 3 screenshots into `docs/review/b4-review-laptop.png` and `docs/review/b4-review-phone.png`.
- [ ] Record a 30 to 60 second video of the change on a lane worktree. Save it as `docs/review/b4-review.mp4`.
- [ ] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's go.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Review comments triaged.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The owner squash-merges its own PR.

## Let staff trade and cover shifts (B5)

**Depends on.** B4.

**Files.**

- [ ] Create `migrations/0005_trades.sql`.
- [ ] Create `src/worker/schedule/trade.ts` and `src/worker/routes/trades.ts`.
- [ ] Create `src/app/pages/Trades/`.
- [ ] Edit `src/app/pages/Schedule/MyShifts.tsx`.

**Build.**

- [ ] Create the `trade` table.
- [ ] Implement the trade state machine in `trade.ts`. Approval reassigns the shift in the same transaction.
- [ ] Run `findConflicts` for the taker before a trade can be accepted.
- [ ] Build offer, accept and approve screens, with open offers visible to eligible coworkers.
- [ ] Expire an offer when its shift starts.

**You see.**

- [ ] A person offers a shift, a coworker accepts, a manager approves, and the shift moves.
- [ ] Hours for both people change with the move.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] `test/trade.test.ts` gains every transition, the conflict refusal and the expiry. Run `npm test -- trade`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `inherit-parent` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Run the time-off approval scenario from B4 at trunk and head. Save `timeoff-regression.png`. Pass when both behave the same.
- [ ] Lane 2. Laptop 1440x900. Full trade between two people with manager approval. Save `trade-approved.png`. Pass when the grid shows the new owner and both totals change.
- [ ] Lane 3. Phone 390x844. Offer a shift from My shifts and accept it on a second phone. Save `trade-phone.png`. Pass when both steps take two taps or fewer after opening the shift.
- [ ] Lane 4. Offer a shift to anyone. Save `open-offer.png`. Pass when only people without a conflict see it.
- [ ] Lane 5. Accept a trade that would double book the taker. Save `trade-conflict.png`. Pass when acceptance is refused with the reason.
- [ ] Lane 6. Manager declines an accepted trade. Save `trade-declined.png`. Pass when the shift stays with the original person and both are told.
- [ ] Lane 7. Cancel an offer before anyone accepts. Save `trade-cancelled.png`. Pass when it leaves every list.
- [ ] Lane 8. Two people accept the same open offer at once. Save `trade-race.png`. Pass when exactly one acceptance succeeds.
- [ ] Lane 9. Let an offer pass its shift start with the clock advanced. Save `trade-expired.png`. Pass when the state is expired and it cannot be accepted.
- [ ] Lane 10. A person tries to offer a shift that is not theirs through the API. Save `trade-forbidden.png`. Pass when the response is 403.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. CPU time of the approve-trade request.
- [ ] Probe. Run `npm run perf -- trade` ten times. Trunk has no trades, so only the head produces the metric.
- [ ] Baseline. Record that trunk has no trades and therefore no baseline value.
- [ ] Rule. Fail when the median CPU time exceeds 8 ms.

**Review gate.** The operator reviews before merge.

- [ ] Copy the lane 2 and lane 3 screenshots into `docs/review/b5-review-laptop.png` and `docs/review/b5-review-phone.png`.
- [ ] Record a 30 to 60 second video of the change on a lane worktree. Save it as `docs/review/b5-review.mp4`.
- [ ] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's go.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Review comments triaged.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The owner squash-merges its own PR.

## Sync shifts to Google Calendar (B6)

**Depends on.** B5.

**Files.**

- [ ] Create `migrations/0006_calendar.sql`.
- [ ] Create `src/worker/calendar/client.ts`, `src/worker/calendar/outbox.ts` and `src/worker/calendar/crypto.ts`.
- [ ] Create `src/worker/routes/calendar.ts` and `src/worker/cron.ts`.
- [ ] Create `src/app/pages/Settings/Calendar.tsx`.
- [ ] Edit `src/worker/schedule/week.ts`, `src/worker/schedule/trade.ts` and `scripts/fake-google.ts`.
- [ ] Create `docs/google-setup.md`.

**Build.**

- [ ] Create the `calendar_link` and `sync_outbox` tables.
- [ ] Implement the connect flow for the business account with the `calendar.app.created` and `calendar.acls` scopes.
- [ ] Encrypt the refresh token with `TOKEN_KEY` in `crypto.ts`.
- [ ] Write an outbox row in the same transaction as every shift insert, update, delete, publish and trade approval.
- [ ] Derive the Google event id from the shift id in `outbox.ts`.
- [ ] Send at most 40 outbox rows per invocation, with backoff on failure, from the request tail and from the cron handler.
- [ ] Create and share one calendar per person, and show each link's state on the settings page.
- [ ] Write the Google Cloud steps in `docs/google-setup.md`, with the In production status called out.

**You see.**

- [ ] After connecting, publishing a week creates one event per shift in each person's calendar.
- [ ] Editing or deleting a shift changes or removes its event within one cron interval.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] `test/outbox.test.ts` gains cases for retry after a 500, a duplicate insert answered with 409, and the batch limit. Run `npm test -- outbox`.
- [ ] `test/calendar.test.ts` gains cases that unpublished shifts never sync and that removal deletes the event. Run `npm test -- calendar`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `inherit-parent` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Run the trade scenario from B5 at trunk and head with calendar not connected. Save `trade-regression.png`. Pass when both behave the same and the head queues nothing.
- [ ] Lane 2. Laptop 1440x900. Connect the fake Google account and publish a week. Save `sync-publish.png`. Pass when the fake holds one event per shift with the right times and time zone.
- [ ] Lane 3. Phone 390x844. Open the calendar settings page. Save `calendar-phone.png`. Pass when each person's link state is readable without horizontal scroll.
- [ ] Lane 4. Edit a synced shift's time. Save `sync-edit.png`. Pass when the fake shows one event with the new time and no duplicate.
- [ ] Lane 5. Delete a synced shift. Save `sync-delete.png`. Pass when the event is gone from the fake.
- [ ] Lane 6. Approve a trade. Save `sync-trade.png`. Pass when the event leaves the giver's calendar and appears in the taker's.
- [ ] Lane 7. Make the fake return 500 for one minute, then recover. Save `sync-retry.png`. Pass when every change arrives exactly once after recovery.
- [ ] Lane 8. Publish 120 shifts at once. Save `sync-batch.png`. Pass when no invocation makes more than 40 Google calls and all 120 events exist within three cron runs.
- [ ] Lane 9. Revoke the token in the fake. Save `sync-revoked.png`. Pass when the settings page shows a reconnect prompt and the outbox keeps its rows.
- [ ] Lane 10. Invite a new person after connecting. Save `sync-new-person.png`. Pass when a calendar is created and shared as reader with their email.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. CPU time added to a shift save by the outbox write, and the time for 40 changes to reach the fake.
- [ ] Probe. Run `npm run perf -- sync` ten times at the head. Run `npm run perf -- week` at trunk and head, interleaved, for the save path.
- [ ] Baseline. Record the trunk shift-save median first.
- [ ] Rule. Fail when the head shift save exceeds trunk by more than 1 ms, or when 40 changes take longer than 10 s to reach the fake.

**Review gate.** The operator reviews before merge.

- [ ] Copy the lane 2 and lane 3 screenshots into `docs/review/b6-review-laptop.png` and `docs/review/b6-review-phone.png`.
- [ ] Record a 30 to 60 second video of the change on a lane worktree. Save it as `docs/review/b6-review.mp4`.
- [ ] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's go.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Review comments triaged.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The owner squash-merges its own PR.

## Report hours from the schedule (B7)

**Depends on.** B3.

**Files.**

- [ ] Create `src/worker/schedule/periods.ts` and `src/worker/routes/hours.ts`.
- [ ] Create `src/app/pages/Hours/`.

**Build.**

- [ ] Implement `periodFor` in `periods.ts` for weekly, two-weekly, twice-monthly and monthly pay periods.
- [ ] Sum published shifts per person per period in `hours.ts`, with the shifts listed under each total.
- [ ] Build the hours page for managers and a my-hours view for staff.
- [ ] Export the period as CSV with one row per shift and one total row per person.

**You see.**

- [ ] The hours page shows each person's total for the pay period, and it changes when a shift is edited.
- [ ] The CSV opens in a spreadsheet with the same totals.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] `test/periods.test.ts` gains boundary cases for each period kind. Run `npm test -- periods`.
- [ ] `test/hours-report.test.ts` gains cases that drafts are excluded and that an edited shift changes the total. Run `npm test -- hours-report`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `inherit-parent` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Run the publish scenario from B3 at trunk and head. Save `publish-regression.png`. Pass when weekly totals in the grid match on both.
- [ ] Lane 2. Laptop 1440x900. Open the hours page for a period with 40 shifts. Save `hours-laptop.png`. Pass when every total equals the sum of the listed shifts.
- [ ] Lane 3. Phone 390x844. Open my hours as staff. Save `hours-phone.png`. Pass when only that person's shifts and total show.
- [ ] Lane 4. Edit a past shift's end time, then reload hours. Save `hours-edit.png`. Pass when the total changes by the edited amount.
- [ ] Lane 5. Download the CSV. Save `hours-csv.png`. Pass when its per-person totals equal the page totals.
- [ ] Lane 6. Switch the pay period from weekly to twice-monthly in settings. Save `period-switch.png`. Pass when period boundaries move and no shift is counted twice.
- [ ] Lane 7. View a period that spans a draft week. Save `hours-draft.png`. Pass when draft shifts are excluded and the page says so.
- [ ] Lane 8. View a period that contains a shift ending after midnight on the last day. Save `hours-boundary.png`. Pass when the shift counts once, in the period of its start date.
- [ ] Lane 9. Staff requests another person's hours through the API. Save `hours-forbidden.png`. Pass when the response is 403.
- [ ] Lane 10. View a period after a trade was approved. Save `hours-trade.png`. Pass when the hours sit with the person who worked the shift.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. CPU time of the hours API for a period with 200 shifts.
- [ ] Probe. Run `npm run perf -- hours` ten times. Trunk has no hours report, so only the head produces the metric.
- [ ] Baseline. Record that trunk has no hours report and therefore no baseline value.
- [ ] Rule. Fail when the median CPU time exceeds 8 ms.

**Review gate.** The operator reviews before merge.

- [ ] Copy the lane 2 and lane 3 screenshots into `docs/review/b7-review-laptop.png` and `docs/review/b7-review-phone.png`.
- [ ] Record a 30 to 60 second video of the change on a lane worktree. Save it as `docs/review/b7-review.mp4`.
- [ ] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's go.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Review comments triaged.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The owner squash-merges its own PR.

## Add tasks and opening and closing checklists (B8)

**Depends on.** B3.

**Files.**

- [ ] Create `migrations/0007_tasks.sql`.
- [ ] Create `src/worker/tasks/checklist.ts`, `src/worker/tasks/recurring.ts` and `src/worker/routes/tasks.ts`.
- [ ] Create `src/app/pages/Today/` and `src/app/pages/Settings/Checklists.tsx`.
- [ ] Edit `src/worker/cron.ts`.

**Build.**

- [ ] Create the `task`, `recurring_task`, `checklist_template`, `checklist_item`, `checklist_run` and `checklist_run_item` tables.
- [ ] Create each day's checklist runs and recurring tasks in `cron.ts`, keyed by date so a rerun creates nothing new.
- [ ] Build the Today page, which shows the signed-in person's shift, its tasks and the open checklists.
- [ ] Record who ticked each item and when.
- [ ] Build the checklist template editor and the task assignment controls in the schedule editor.

**You see.**

- [ ] Staff open Today, tick the opening checklist and their tasks, and a manager sees who did what.
- [ ] Tomorrow's checklists appear without anyone creating them.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] `test/checklist.test.ts` gains cases that a run is created once per day and that template edits do not change past runs. Run `npm test -- checklist`.
- [ ] `test/recurring.test.ts` gains weekday cases across a week-start change. Run `npm test -- recurring`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `inherit-parent` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Run the shift edit scenario from B3 at trunk and head. Save `edit-regression.png`. Pass when both behave the same.
- [ ] Lane 2. Laptop 1440x900. Create an opening checklist with eight items in settings. Save `template.png`. Pass when items reorder by drag and save.
- [ ] Lane 3. Phone 390x844. Tick the opening checklist on Today. Save `today-phone.png`. Pass when each tap target is at least 44 px and a tick shows at once.
- [ ] Lane 4. Assign two tasks to a shift, complete one as staff. Save `tasks.png`. Pass when the manager view shows one done with the person and time.
- [ ] Lane 5. Run the cron handler twice for the same date. Save `cron-twice.png`. Pass when exactly one run per template exists.
- [ ] Lane 6. Edit a template after a run exists. Save `template-edit.png`. Pass when yesterday's run keeps its original items.
- [ ] Lane 7. Create a recurring task for Mondays and advance the clock to Monday. Save `recurring.png`. Pass when the task appears on Monday only.
- [ ] Lane 8. Untick an item ticked by someone else. Save `untick.png`. Pass when the audit trail records both actions.
- [ ] Lane 9. Open Today on a day with no shift for the signed-in person. Save `today-empty.png`. Pass when the page says so and still shows the day's checklists as read-only.
- [ ] Lane 10. Tick an item while offline, then reconnect. Save `offline-tick.png`. Pass when the app shows the failed save and retries it on reconnect.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. Time from tap to visible tick on Today, and CPU time of the Today API.
- [ ] Probe. Run `npm run perf -- today` ten times. Trunk has no Today page, so only the head produces the metric.
- [ ] Baseline. Record that trunk has no Today page and therefore no baseline value.
- [ ] Rule. Fail when the tick takes longer than 100 ms to show or the API median CPU time exceeds 8 ms.

**Review gate.** The operator reviews before merge.

- [ ] Copy the lane 2 and lane 3 screenshots into `docs/review/b8-review-laptop.png` and `docs/review/b8-review-phone.png`.
- [ ] Record a 30 to 60 second video of the change on a lane worktree. Save it as `docs/review/b8-review.mp4`.
- [ ] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's go.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Review comments triaged.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The owner squash-merges its own PR.

## Add the configurable shift log (B9)

**Depends on.** B8.

**Files.**

- [ ] Create `migrations/0008_log.sql`.
- [ ] Create `src/worker/log/fields.ts` and `src/worker/routes/log.ts`.
- [ ] Create `src/app/pages/Today/ShiftLog.tsx`, `src/app/pages/Log/` and `src/app/pages/Settings/LogFields.tsx`.

**Build.**

- [ ] Create the `log_field` and `log_entry` tables.
- [ ] Define the field kinds in `fields.ts` as one registry. The kinds are number, text, yes or no, and a list of timestamps.
- [ ] Build the field editor in settings.
- [ ] Add the log to Today, with a one-tap add for timestamp fields.
- [ ] Build the manager view by day, and a per-field chart for number fields over a date range after loading the `dataviz` skill.

**You see.**

- [ ] A manager defines a field, and staff see it on their shift and fill it in.
- [ ] A number field shows as a trend over the last 30 days.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] `test/log-fields.test.ts` gains validation cases for each kind. Run `npm test -- log-fields`.
- [ ] `test/log.test.ts` gains a case that archiving a field keeps its past entries. Run `npm test -- log`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `inherit-parent` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Run the checklist tick scenario from B8 at trunk and head. Save `tick-regression.png`. Pass when both behave the same.
- [ ] Lane 2. Laptop 1440x900. Define a number field and a timestamp-list field. Save `fields.png`. Pass when both appear on Today for a person on shift.
- [ ] Lane 3. Phone 390x844. Tap the timestamp field five times across a shift. Save `timestamps-phone.png`. Pass when five times list in order in the business time zone.
- [ ] Lane 4. Enter text in a number field. Save `number-invalid.png`. Pass when the entry is refused with a message beside the field.
- [ ] Lane 5. View a day with two shifts as manager. Save `log-day.png`. Pass when each shift's entries show under its person.
- [ ] Lane 6. Open the trend for a number field over 30 days. Save `log-trend.png`. Pass when the chart has labelled axes and the values match the entries.
- [ ] Lane 7. Archive a field. Save `field-archived.png`. Pass when it leaves Today and past entries remain in the manager view.
- [ ] Lane 8. Rename a field. Save `field-renamed.png`. Pass when past entries show under the new name.
- [ ] Lane 9. Turn the shift log module off. Save `log-off.png`. Pass when Today hides the log and the route returns 404.
- [ ] Lane 10. Staff edits another person's log entry through the API. Save `log-forbidden.png`. Pass when the response is 403.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. CPU time of the Today API with ten log fields, and of the 30-day trend API.
- [ ] Probe. Run `npm run perf -- today` at trunk and head, interleaved. Run `npm run perf -- trend` at the head.
- [ ] Baseline. Record the trunk Today median first.
- [ ] Rule. Fail when the head Today median exceeds trunk by more than 2 ms, or the trend API median exceeds 8 ms.

**Review gate.** The operator reviews before merge.

- [ ] Copy the lane 2 and lane 3 screenshots into `docs/review/b9-review-laptop.png` and `docs/review/b9-review-phone.png`.
- [ ] Record a 30 to 60 second video of the change on a lane worktree. Save it as `docs/review/b9-review.mp4`.
- [ ] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's go.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Review comments triaged.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The owner squash-merges its own PR.

## Add announcements and the handbook (B10)

**Depends on.** B2.

**Files.**

- [ ] Create `migrations/0009_comms.sql`.
- [ ] Create `src/worker/routes/announcements.ts` and `src/worker/routes/handbook.ts`.
- [ ] Create `src/app/pages/Announcements/` and `src/app/pages/Handbook/`.
- [ ] Create `src/app/lib/markdown.ts`.

**Build.**

- [ ] Create the `announcement`, `announcement_ack` and `handbook_page` tables.
- [ ] Render Markdown through one sanitising function in `markdown.ts`.
- [ ] Build posting, pinning and expiry for announcements, with an unread badge in the navigation.
- [ ] Record acknowledgements and show managers who has not read a post.
- [ ] Build handbook pages with ordering, an editor for managers and search by title and text.

**You see.**

- [ ] A manager posts an announcement, staff see a badge and acknowledge it, and the manager sees the list of readers.
- [ ] The handbook shows ordered pages that managers edit in place.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] `test/markdown.test.ts` gains cases that script tags, event attributes and `javascript` links are removed. Run `npm test -- markdown`.
- [ ] `test/announcements.test.ts` gains cases for expiry and for one acknowledgement per person. Run `npm test -- announcements`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `inherit-parent` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Run the staff navigation scenario from B2 at trunk and head. Save `nav-regression.png`. Pass when role limits hold on both.
- [ ] Lane 2. Laptop 1440x900. Post a pinned announcement. Save `announce-post.png`. Pass when it shows first for every person.
- [ ] Lane 3. Phone 390x844. Read and acknowledge as staff. Save `announce-ack-phone.png`. Pass when the badge clears and the manager's reader list gains the name.
- [ ] Lane 4. Post an announcement that expired yesterday. Save `announce-expired.png`. Pass when staff do not see it and managers see it under past posts.
- [ ] Lane 5. Paste a script tag and an image with an `onerror` attribute into a handbook page. Save `xss.png`. Pass when neither runs and the text shows inert.
- [ ] Lane 6. Reorder handbook pages by drag. Save `handbook-order.png`. Pass when the order persists after reload.
- [ ] Lane 7. Search the handbook for a word that is only in a page body. Save `handbook-search.png`. Pass when that page is the first result.
- [ ] Lane 8. Edit a page as manager while staff has it open. Save `handbook-live.png`. Pass when the staff view shows the new text on next visit.
- [ ] Lane 9. Staff posts an announcement through the API. Save `announce-forbidden.png`. Pass when the response is 403.
- [ ] Lane 10. Open a long handbook page on a phone. Save `handbook-phone.png`. Pass when headings are tappable from a contents list and text stays at 16 px or larger.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. CPU time of the announcements list and of rendering a 20 kB handbook page.
- [ ] Probe. Run `npm run perf -- comms` ten times. Trunk has neither, so only the head produces the metric.
- [ ] Baseline. Record that trunk has no announcements or handbook and therefore no baseline value.
- [ ] Rule. Fail when the API median CPU time exceeds 8 ms or the page takes longer than 200 ms to render.

**Review gate.** The operator reviews before merge.

- [ ] Copy the lane 2 and lane 3 screenshots into `docs/review/b10-review-laptop.png` and `docs/review/b10-review-phone.png`.
- [ ] Record a 30 to 60 second video of the change on a lane worktree. Save it as `docs/review/b10-review.mp4`.
- [ ] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's go.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Review comments triaged.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The owner squash-merges its own PR.

## Add shared-device mode and home screen install (B11)

**Depends on.** B8.

**Files.**

- [ ] Create `migrations/0010_devices.sql`.
- [ ] Create `src/worker/auth/device.ts` and `src/worker/auth/pin.ts`.
- [ ] Create `src/app/pages/Settings/Devices.tsx` and `src/app/shell/PinPrompt.tsx`.
- [ ] Create `src/worker/routes/manifest.ts` and the icon set in `public/icons/`.
- [ ] Edit `src/worker/auth/guard.ts`.

**Build.**

- [ ] Create the `device` table and add the PIN columns to `person`.
- [ ] Let a manager register the current browser as a shared device for one location.
- [ ] Implement PIN set, check and a lockout after five failures in `pin.ts`, inside the CPU budget in `docs/architecture.md`.
- [ ] Require a PIN on a shared device before any action is recorded, and record it under that person.
- [ ] Limit a shared device to Today, the schedule and the handbook.
- [ ] Serve the web manifest with the business name from settings and add install hints for iOS and Android.

**You see.**

- [ ] A store tablet stays signed in, and each tick asks for a PIN and is recorded under the right person.
- [ ] The app installs to a phone home screen and opens without browser controls.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] `test/pin.test.ts` gains cases for a wrong PIN, lockout, lockout expiry and a duplicate PIN refusal. Run `npm test -- pin`.
- [ ] `test/device.test.ts` gains the route table for a device session. Run `npm test -- device`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `inherit-parent` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Run the checklist tick scenario from B8 at trunk and head on a personal session. Save `tick-regression.png`. Pass when no PIN is asked on a personal session.
- [ ] Lane 2. Tablet 1024x768. Register a shared device and tick an item with a PIN. Save `device-tick.png`. Pass when the tick records the PIN owner.
- [ ] Lane 3. Phone 390x844. Set a PIN from the profile page. Save `pin-set-phone.png`. Pass when the numeric keypad opens and the PIN is never shown in clear.
- [ ] Lane 4. Enter a wrong PIN five times. Save `pin-lockout.png`. Pass when the sixth try is refused even with the right PIN until the lockout ends.
- [ ] Lane 5. Open settings and hours on a shared device. Save `device-limits.png`. Pass when both are absent and their routes return 403.
- [ ] Lane 6. Revoke the device from another browser. Save `device-revoked.png`. Pass when its next request returns 401.
- [ ] Lane 7. Leave the device idle after a PIN entry. Save `pin-timeout.png`. Pass when the next action after 60 s asks for a PIN again.
- [ ] Lane 8. Install on an emulated Android phone. Save `install-android.png`. Pass when the app opens standalone with the business name and theme colour.
- [ ] Lane 9. Check iOS meta tags and safe areas on an emulated iPhone with a notch. Save `install-ios.png`. Pass when no content sits under the notch or the home indicator.
- [ ] Lane 10. Set a PIN that another person at the same location already uses. Save `pin-duplicate.png`. Pass when the app refuses it without revealing whose it is.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. CPU time of a PIN check.
- [ ] Probe. Run `npm run perf -- pin` fifty times. Trunk has no PIN, so only the head produces the metric.
- [ ] Baseline. Record that trunk has no PIN and therefore no baseline value.
- [ ] Rule. Fail when the 95th percentile CPU time exceeds 8 ms.

**Review gate.** The operator reviews before merge.

- [ ] Copy the lane 2 and lane 3 screenshots into `docs/review/b11-review-laptop.png` and `docs/review/b11-review-phone.png`.
- [ ] Record a 30 to 60 second video of the change on a lane worktree. Save it as `docs/review/b11-review.mp4`.
- [ ] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's go.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Review comments triaged.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The owner squash-merges its own PR.

## Import a spreadsheet and rehearse a new business setup (B12)

**Depends on.** B6, B7, B9, B10 and B11.

**Operator decision, 2026-12-14.** The importer is a standard of the app and is not related to any particular spreadsheet. It understands one format, and a one-off converter outside the app turns a particular sheet into it. This replaces the earlier wording below where they differ.

**Files, as built.**

- [x] `src/shared/importFormat.ts`: the standard format in one Zod schema (`importRowSchema`), the column mapping, the CSV reader and the one pure parser for dates and times. The page and the Worker share it.
- [x] `src/worker/import/schedule.ts` plans one part of a file against the app; `src/worker/import/people.ts` matches names and locations; `src/worker/routes/import.ts` serves `GET /api/import`, `POST /api/import/preview` and `POST /api/import/commit`, owner only and refused on shared devices.
- [x] `importShifts` in `src/worker/schedule/shifts.ts` is the one write, through `commit`, with `queueImportedShifts` in `src/worker/calendar/outbox.ts`.
- [x] `src/app/pages/Settings/Import.tsx` at `/settings/import`.
- [x] `scripts/examples/sheet-to-csv.ts`, the example converter for one block-style layout. Nothing under `src/` imports it.
- [x] `scripts/setup.ts`, `scripts/rehearse.ts`, `scripts/deploy-button.ts` and `scripts/perf/import.ts`.
- [x] `docs/deploy.md`, `docs/import.md`, `README.md`, and `docs/handoff.md` reorganised into one ordered list.

**Build, as built.**

- [x] The owner maps their own columns to date, person, start, end (or one column with both times), location and note. The mapping goes with every request, and the Worker reads each row with it.
- [x] The preview lists rows to add, rows already there, rows it cannot read with their row numbers, names and locations to match, skipped rows and flagged rows. Nothing is saved until the owner confirms.
- [x] Imported shifts are keyed by person, date and start, checked inside the insert, so a second import or a retried part adds nothing.
- [x] The page sends the file in parts of 40 rows, for the preview and the import, each part one request inside the free plan's CPU, subrequest, bound-value and row-write limits.
- [ ] Deploy to a fresh Cloudflare account with the button and record every manual step. Not done: deploying is the operator's. `docs/deploy.md` describes both ways and `docs/handoff.md` lists what only a real deployment proves.

**You see.**

- [ ] A year of schedule history imports in one pass, and a second import of the same file changes nothing.
- [ ] A person with no prior setup goes from the README to a working app by following `docs/deploy.md`.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] `test/import.test.ts` gains cases for name mapping, unreadable times, duplicates and a second import. Run `npm test -- import`.
- [ ] `test/setup-script.test.ts` gains a dry-run case that lists every step without calling Cloudflare. Run `npm test -- setup-script`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `inherit-parent` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Run the publish and sync scenario from B6 at trunk and head. Save `sync-regression.png`. Pass when both behave the same.
- [ ] Lane 2. Laptop 1440x900. Import a 750-row fixture CSV. Save `import-preview.png`. Pass when the preview counts match the fixture's known totals.
- [ ] Lane 3. Confirm the import. Save `import-done.png`. Pass when hours per person for one month equal the fixture's expected totals.
- [ ] Lane 4. Import the same file again. Save `import-twice.png`. Pass when the preview shows zero rows to create.
- [ ] Lane 5. Import a file with times written as `2-7` and `open-close`. Save `import-odd-times.png`. Pass when the first is read as 14.00 to 19.00 and the second is listed as unreadable with its row number.
- [ ] Lane 6. Map three spellings of one name to one person. Save `import-names.png`. Pass when all their rows land on that person.
- [ ] Lane 7. Phone 390x844. Open the import page. Save `import-phone.png`. Pass when the page explains that import needs a larger screen and offers nothing that breaks.
- [ ] Lane 8. Run `npm run setup -- --dry-run`. Save `setup-dry-run.png`. Pass when it prints every step and exits 0 without network calls.
- [ ] Lane 9. Follow `docs/deploy.md` from an empty directory against a local Worker. Save `deploy-doc.png`. Pass when no step needs knowledge that the doc does not give.
- [ ] Lane 10. Import with calendar connected. Save `import-sync.png`. Pass when only future shifts are queued for sync and past shifts are not.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. Time to preview and to commit a 750-row import.
- [ ] Probe. Run `npm run perf -- import` five times. Trunk has no importer, so only the head produces the metric.
- [ ] Baseline. Record that trunk has no importer and therefore no baseline value.
- [ ] Rule. Fail when the preview takes longer than 3 s, the commit takes longer than 10 s, or any single invocation writes more than 500 rows.

**Review gate.** None. B12 is not review-gated.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Review comments triaged.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The owner squash-merges its own PR.

## Close the program

- [ ] Every box above is checked with its evidence.
- [ ] The operator has deployed to a real Cloudflare account with the button and connected a real Google account, and `docs/deploy.md` records what happened.
- [ ] Reply to the operator with the report the execution playbook names.

## Appendix A. Prototype evidence

No prototype has run. The repo has no code and the operator's Cloudflare and Google accounts are not connected to this machine. The findings below come from the vendor documentation, read on 2026-12-13. Each unproven item names the PR that proves it.

**Read in the documentation.**

- The Deploy to Cloudflare button creates a D1 database that the wrangler config declares, and it runs the `deploy` script from `package.json`. The Cloudflare example runs `wrangler d1 migrations apply` before `wrangler deploy`. The source is `developers.cloudflare.com/workers/platform/deploy-buttons`.
- The button needs a public repository on GitHub or GitLab. It clones the repo into the deployer's own account.
- The button collects secrets from `.dev.vars.example`, with descriptions from `cloudflare.bindings` in `package.json`.
- The free plan allows 100,000 requests per day, 10 ms of CPU per invocation, and for D1 5 million rows read and 100,000 rows written per day.
- Google accepts `calendar.app.created` for creating calendars and for event changes. Sharing a calendar needs `calendar.acls`.
- A Google OAuth app in Testing status loses its refresh token after seven days. An app in production status does not, and an unverified app may serve up to 100 users.
- A Google event may carry an id the client chose, from the characters a to v and 0 to 9, between 5 and 1024 long.

**Still unproven.**

- Whether the config must omit `database_id` for the button. The Cloudflare pages disagree. B1 tests it and B12 proves it on a real account.
- Whether the button deploys the cron trigger and the static assets. The button page does not mention either. B12 proves it.
- Whether every key in `.dev.vars.example` becomes a prompt on the button's setup page. B12 proves it.
- Whether a shared calendar appears in an employee's Google Calendar by itself or needs a click in the sharing email. The operator checks this in B6.
- Whether Google marks `calendar.app.created` and `calendar.acls` as sensitive, which decides if the owner sees the unverified-app warning. The operator checks this in B6.
- How Google answers a second insert with the same event id. The outbox treats a 409 as success, and B6 checks that against the real API.

## Appendix B. Alternatives rejected

- **Cloudflare Access for sign-in.** It needs manual Zero Trust setup in every business's dashboard. Google sign-in reuses the Google Cloud project that Calendar sync already needs.
- **One hosted service for every business.** It would make setup one sign-up, but someone would have to run it, pay for it and hold every business's data. One deployment per business keeps the data with its owner.
- **Inviting staff as guests on each event.** Google can hide invitations from unknown senders, and every shift would send an email. A shared calendar per person avoids both.
- **A subscribed calendar feed.** It needs no Google setup, but Google refreshes it every several hours, so a same-day change can be missed.
- **A Google service account as the calendar owner.** Google's documentation warns of unexpected behavior when a service account owns a calendar.
- **Cloudflare Queues for sync.** An outbox table and the cron trigger give the same retries with one fewer resource to provision.
- **A timesheet that staff edit and managers approve.** The operator chose hours taken from the schedule. Clock in and clock out is recorded in `docs/features.md` as a later feature.
- **Shipping the retail modules now.** They are recorded in `docs/retail-modules.md` and get their own design pass.

## Appendix C. Risks

- **The deploy button does less than the docs imply.** It lands in B12. The owner keeps `npm run setup` working as the fallback and documents whichever path worked.
- **Google setup is the slowest step for a new business.** It lands in B6. The owner writes `docs/google-setup.md` with a screenshot per step and counts the clicks.
- **The 10 ms CPU limit on the free plan.** It lands in every PR's perf block. The owner watches the PIN check in B11 and the import in B12 most closely.
- **The repository must be public for the button.** The data rule in the program checklist applies from B1. The owner scans each diff for real names, emails and phone numbers.
- **No `control-ui` skill is installed.** Live lanes use the `playwright-cli` skill. The owner confirms in B1 that it can drive two viewports and save screenshots.
- **No `cursor-team-kit` plugin is installed.** The `/deslop` step falls back to the unslop rules applied by hand.
- **Sibling PRs both add a migration.** The migration order rule in the program checklist covers it. The owner renumbers at rebase.
- **Local Workers timing differs from production.** Perf budgets are checked locally with margin. B12 measures the same requests on the real deployment.

## Appendix D. Links and reading list

- Read `docs/features.md`, `docs/architecture.md` and `docs/retail-modules.md` before editing.
- Load the `ui-ux-pro-max`, `apple-design` and `modern-web-guidance` skills before any page work, the `mobile-native` skill before any phone layout, and the `dataviz` skill before the chart in B9.
- Load the `workers-best-practices` and `wrangler` skills before B1.
- B3 and B6 get the `how` skill before implementation, because the grid interaction and the sync outbox are the two hardest designs. B6 also gets the `interrogate` skill.
- Keep a decision trail per the `show-me-your-work` skill, in `docs/trail.md`.
- Cloudflare deploy buttons are documented at `developers.cloudflare.com/workers/platform/deploy-buttons`.
- Google Calendar scopes are documented at `developers.google.com/workspace/calendar/api/auth`.
