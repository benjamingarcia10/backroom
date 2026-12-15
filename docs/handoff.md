# Handoff

Items for the operator, collected while the plan runs. Each phase adds a section. Nothing here blocked the build. Each item says what was assumed and what you could ask for instead.

## B1. Scaffold, database and app shell

### Things only you can do

- **Set the repository address in the deploy button.** `README.md` points the button at `https://github.com/OWNER/backroom`. Replace `OWNER` once the public GitHub repository exists. The button needs a public repository.
- **Check the shell on a real phone.** The phone tests run in an emulated 390 by 844 Chromium with touch. They prove the layout, the safe-area padding and the sheet drag. They cannot prove how a tap, a scroll bounce or the on-screen keyboard feels. Run `npm run dev -- --host`, open the address on a phone on the same network, and look at Today, More, and the sheet on `/dev/ui`.

### Choices made for you

- **The app stays on Wrangler, not the new `cf` tool.** Cloudflare's newest Vite plugin (2.x) and its `cf` command want a `cloudflare.config.ts` file. Cloudflare's deploy button page, read on 2026-12-13, says that for `cf` projects the button ignores the `deploy` script and does not ask for secrets. Backroom needs both, to run the migrations and to collect the five secrets. So the build uses `wrangler.jsonc` and the 1.x line of the Vite plugin, which Cloudflare still publishes. `wrangler` prints a banner that recommends `cf`. You could ask for a move to `cf` later, once its button support covers migrations and secrets.
- **The database has a name and no id in `wrangler.jsonc`.** Local development, local migrations, the tests and `wrangler deploy --dry-run` all work in that shape, checked on this machine. Whether the deploy button then creates the database on a real account is still unproven until B12.
- **The accent colour is a deep green-teal, with a neutral warm grey around it.** It reads as calm and belongs to no trade. All colours live in `src/app/styles/tokens.css`, so a different accent is a change to seven lines.
- **A components page ships at `/dev/ui`.** It is not in the navigation. It shows every shared control and lets the browser tests exercise dialogs, sheets and toasts. You could ask to leave it out of production builds.
- **Browser tests run in Chromium only.** Safari and Firefox are not installed by `npm run e2e`. The styles keep fallbacks for both. You could ask for a WebKit project in `playwright.config.ts`.

### Known limits

- `wrangler deploy --dry-run` prints the `DB` binding and the assets but not the cron. The automated check reads the cron from the config file the dry run reports using.
- The first-load time, about 0.1 s, is measured over loopback with no network delay. It shows the app's own work only. B12 measures the real deployment.
- Until sign-in lands in B2, the shell shows every section to everyone.

## B2. Sign-in, people, invites and the setup wizard

### Things only you can do

- **Create the Google OAuth client before the first real deployment.** Sign-in needs a Google Cloud project with an OAuth client of type "Web application". Add `https://<your-worker-address>/api/auth/google/callback` as an authorized redirect URI. Put the client ID and secret in the `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` secrets. Everything in this phase was built and tested against the fake Google server on this machine. No request has gone to the real Google yet. B12 rehearses that.
- **Try the wizard on a real phone.** The tests prove that no step scrolls sideways, that every input has 16 px text so iOS will not zoom, and that the Continue button stays on screen. They cannot prove how the native time and date pickers feel. Run `npm run dev -- --host`, open the address on a phone, sign in as `owner@example.com` without seeding first, and walk the five steps.

### Choices made for you

- **Invites do not send email.** The app has no mail service. An invite adds the person, and the People page tells the inviter to send them the app's address. They join the first time they sign in with that Google account. You could ask for email through Cloudflare Email Service, which needs a domain you own.
- **A manager can invite and remove staff only.** Only an owner can make someone a manager or an owner, change a manager, or remove one. The app refuses to remove or demote the last active owner. You could ask for managers to have no people powers at all.
- **Closing before opening is an error unless "Open past midnight" is on.** The plan's check wants a closing time before the opening time caught as a mistake. A bar that closes at 2 AM is not a mistake. Each location has an "Open past midnight" switch that allows it.
- **Tasks and checklists are one module, and shared devices is a module.** The switch list follows the feature list. B1 had tasks and checklists as two ids.
- **Appearance moved out of Settings.** Light and dark is a choice per device, and Settings is for owners only. It now sits in the account sheet with Sign out, which every person can open from their name in the sidebar or their initial in the phone's top bar.
- **A session lasts 30 days and renews while it is used.** Someone who opens the app at least once every two weeks stays signed in. Removing a person ends all their sessions at once.
- **Pay periods.** Weekly and two-weekly periods count from a first day the owner picks. Twice-monthly is the 1st to the 15th and the 16th to the end of the month. Monthly is the calendar month.
- **The wizard suggests shifts.** It offers Morning and Afternoon, cut from the first location's opening hours. The owner can edit, remove or skip them. Special days are set in Settings, not in the wizard.
- **The ID token's signature is not checked.** The Worker receives the token straight from Google's token endpoint over TLS, in answer to a request that carried the client secret. OpenID Connect accepts that as proof of the issuer. The Worker does check the audience, issuer, expiry, nonce and verified-email claims. This keeps heavy cryptography out of the 10 ms budget.
- **`OWNER_EMAIL` matters only before setup.** It decides who may run the wizard. After setup, the people list decides who may sign in, and the last-owner rule prevents a lockout.

### Known limits

- `npm run perf -- auth` cannot read the CPU time Cloudflare would bill, because the local runtime does not report it per request. It reads the runtime process's CPU clock around 300 identical requests and divides. That counts the runtime's own HTTP and database work too, so it is an upper bound: about 4 ms per request on this machine against the 8 ms rule. The whole request, waits included, takes about 15 ms locally, which is disk and loopback time and not CPU. B12 reads real CPU time from the deployed Worker.
- No route belongs to a module yet, so "its route returns 404" is proven for a module-gated route inside the Worker tests and for the handbook page in the browser. The roles test will cover each real module route as soon as a phase declares one.
- Locations cannot be reordered, and an archived location comes back by opening it and pressing Restore.
- A person cannot change their own display name yet. A manager or an owner can.

## B3. The schedule

### Things only you can do

- **Try the schedule on a real phone.** The phone tests run in an emulated 390 by 844 Chromium. They prove that the day list has no sideways scroll, that every day and shift is a target of 44 px or more, and that the editor sheet follows a drag and closes on a swipe down. They cannot prove how the sheet feels under a thumb or how the native time picker behaves. Run `npm run seed`, then `npm run dev -- --host`, open the address on a phone, sign in as `manager@example.com`, and add, edit and remove a shift.
- **Try dragging on a real laptop.** Drag a shift to another day and to another person. The tests drive the same pointer events, and cannot judge whether the motion feels right.

### Choices made for you

- **A person cannot be double-booked.** The app refuses a shift that overlaps another shift of the same person, at any location, and says so under the start time. The features page says the app "flags" double bookings. A refusal is the safer reading, because two overlapping shifts would also count twice in the hours. You could ask for a warning that a manager can override.
- **A closed special day takes no shifts.** The grid hatches the day and offers no add button, the editor greys the day out, and the Worker refuses the save. A special day with its own hours takes shifts as usual. Ordinary closed weekdays, the ones with no opening hours, still take shifts, because stocktakes and deliveries happen on them.
- **Publishing cannot be undone.** A published week stays published. Every later change to it shows to staff at once. The Publish button asks once before it publishes. You could ask for an "unpublish" action, which would also have to remove calendar events once B6 lands.
- **A week is published per location.** Each location has its own draft or published state for each week.
- **Copy last week only fills an empty draft week.** It leaves out a shift whose day is now a closure, whose person has left the team, or whose person already works then at another location, and it says how many it left out.
- **A shift moves inside its own week.** Dragging, the Alt and arrow keys, and the Day field in the editor all stay within the week on screen. To move a shift to another week, remove it and add it there.
- **Staff open the schedule on "My shifts", managers on the team week.** Both can switch. Staff see the team view read-only, and only for published weeks.
- **Hours count real time.** A shift over a daylight saving night is an hour shorter or longer than its clock times, and the totals say so. A shift that ends after midnight counts wholly on the day it starts.
- **The demo fixture carries three shift templates and two weeks of shifts.** The published week is always the current week and the draft is the week after, counted from the day the fixture is seeded.
- **The Today page shows the signed-in person's shift for today**, or their next one.

### Known limits

- `npm run perf -- week` reads CPU time the way the auth probe does, from the local runtime's process clock, so it is an upper bound and it moves with whatever else the machine is doing. On this machine, with another build running beside it, three runs read 6.2, 7.7 and 8.7 ms per request against the 8 ms rule, and in the same conditions `/api/health`, which does almost nothing, read between 5.5 and 9.4 ms. The probe now prints that floor next to its result. The week route's own share is too small to separate from it locally. B12 reads the real CPU time from the deployed Worker. The grid itself is on screen about 17 ms after the response, against a 300 ms rule.
- Changing the day the week starts on, in Settings, after weeks have been scheduled leaves the old weeks stored under their old first day. Their shifts still count for hours and still show in "My shifts", but the team view will not line them up. Set the week start before the first schedule is built.
- Two managers who copy last week into the same empty week in the same instant could both succeed and double the shifts. The second press is refused in every ordinary case, because the week is no longer empty.
- A shift is stored once, on its start date. The team view does not repeat an overnight shift on the following day.
- Dragging works with a mouse or a pen. On a touch laptop, a finger scrolls the page, and a shift moves through the editor.

## B10. Announcements and the handbook

### Things only you can do

- **Try reordering and reading on a real phone.** The browser tests drag a handbook page with an emulated pointer on a 390 by 844 screen, tap the in-page contents list and check that text stays at 16 px or more. They cannot prove how the drag handle feels under a thumb, or how the page scrolls while dragging near the screen edge. Open the handbook on a phone as a manager, press Reorder and drag a page by its handle.

### Choices made for you

- **Markdown, with no HTML.** Posts and pages are written in Markdown with formatting buttons and a preview. Anything typed as HTML shows as the text that was typed. Links work for web addresses, email addresses and paths inside the app, and web links open in a new tab. Images show only from web addresses, and there is no image upload. You could ask for uploads, which need an R2 bucket.
- **A post's date is its last day.** "Last day to show it" is the final date staff see the post, in the business time zone. The day after, it moves to Past, which only managers and owners see. A post with no date stays until someone deletes it. A post that is already past its last day cannot be marked as read.
- **Who counts as a reader.** "Read by 3 of 5" counts active people only. Someone invited who has never signed in is not counted. The author counts as having read their own post.
- **Managers see who has read each post.** Staff see only their own read state. Managers and owners can post, pin, edit and delete any post, including one an owner wrote. Deleting a post also deletes the record of who read it.
- **No notifications.** A new post shows as a count in the navigation and on the Today page, refreshed every minute and whenever the app comes back to the front. The app sends no email or push messages.
- **Handbook pages save over each other only knowingly.** If two managers edit the same page, the second save is refused with a message asking them to copy their text and reload. Reordering saves after each move.
- **Search is simple.** It matches the words typed, anywhere in a title or the text, ignoring case, with title matches first. It does not match word endings or spelling mistakes.

### Known limits

- `npm run perf -- comms` reads runtime CPU the way the auth probe does, so it is an upper bound and noisy on a busy machine. On this machine, while another builder ran checks, the announcements list read about 6 ms per request against the 8 ms rule. The smallest signed-in request, `/api/workplace`, read the same, so most of that figure is the local runtime's own work. B12 reads real CPU time from the deployed Worker.
- Handbook pages keep no history. The audit trail records who changed a page and when, but not the old text.
- Migration `0009_comms.sql` lands before 0003 to 0008, which other phases own. Wrangler applies whichever migrations a database is missing in name order, checked on this machine, so the gap causes no problem.

## B7. Hours

### Things only you can do

- **Open the CSV in your own spreadsheet.** The tests read the file byte for byte: a UTF-8 byte order mark, one row per shift, one total row per person, and totals equal to the page. They cannot open it in Excel, Numbers or Google Sheets. Export a period from the Hours page as a manager and check that names with accents look right and that the Hours column adds up to each Total row.
- **Look at the hours page on a real phone.** The phone tests prove there is no sideways scroll and that each person's card opens to their shifts. They cannot judge how the cards feel under a thumb.

### Choices made for you

- **Hours come from published shifts only.** There is no timesheet and no approval step. When a manager edits or reassigns a shift, the hours change with it the next time the page loads. Draft weeks never count. A manager sees a note naming the draft weeks in the period that were left out, with a link to each. Staff never see drafts.
- **A shift counts in the pay period of the day it starts.** A shift from 8 PM on the last day of a period to 3 AM the next morning counts wholly in the earlier period.
- **Hours are real time worked.** A shift over a daylight saving night counts the hour the clocks add or remove, as the schedule's totals already do.
- **The page shows hours two ways.** `19 h 30 min` for reading and `19.50` for payroll. The CSV uses the decimal, with two places. A person's total row comes from their minutes, so it can differ by 0.01 from the sum of the rounded rows above it when shifts have odd minutes (three 20-minute shifts are 0.33 each and 1.00 together).
- **Staff see only their own hours, under the title "My hours".** They cannot export. Managers and owners see everyone, for one location or for all of them, and can export.
- **The export has no grand total row.** One total row per person keeps a SUM over the Hours column from counting each person twice. A grand total would do the same.
- **A cell that starts with `=`, `+`, `-` or `@` gets a leading apostrophe** in the CSV, so a name typed as a formula shows as text in a spreadsheet and never runs.

### Known limits

- `npm run perf -- hours` reads CPU time from the local runtime's process clock, as the week probe does, so it is an upper bound that moves with the machine's load. See the B7 report for the runs. Most of the route's own cost was turning each shift's clock times into real instants, about 3.4 ms for 200 shifts. Days with no daylight saving change now skip that step, which brings the arithmetic to about 0.05 ms for 200 shifts, measured in Node.
- A period with more than 5,000 published shifts at the chosen locations is refused with a message to choose one location, on the page and for the CSV. It is never cut short. A small business works far below it.
- Clock in and clock out do not exist yet. When they arrive, the report reads actual times in place of scheduled ones in `hoursReport` in `src/worker/schedule/hours.ts`.

## B4. Availability, time off and conflict warnings

### Things only you can do

- **Try the request form and the availability editor on a real phone.** The phone tests run in an emulated 390 by 844 Chromium. They prove that the date fields are native date inputs with 16 px text and a 44 px height, that nothing scrolls sideways, and that a week of availability saves. They cannot show how the phone's own date and time pickers feel. Run `npm run seed`, then `npm run dev -- --host`, open the address on a phone, sign in as `staff1@example.com`, and open Time off.
- **Tell people about an answer yourself for now.** The app sends no email or push message. A person sees the answer when they open Time off. A manager who cancels approved time off is reminded of this in the confirmation.

### Choices made for you

- **A conflict is a warning, not a wall.** A shift on approved time off, outside a person's availability, or on top of another of their shifts is held back once. The editor lists each reason by name and the button changes to "Save anyway". Dragging or stepping a shift with the keyboard asks the same question in a dialog. This replaces the B3 rule that refused a double booking outright. A closed special day is still refused.
- **A conflicting shift stays marked.** The week grid shows a warning mark on the shift, and the day list on a phone writes the reason under it, for as long as the conflict lasts. So time off approved after a shift was placed shows up on the schedule. A screen reader hears the reason as part of the shift.
- **Two overlapping shifts both count toward hours.** Once a manager keeps a double booking, the hours add up both shifts. The mark on each is the reminder.
- **Copy last week brings conflicting shifts along.** The copied week is a draft, each conflicting shift is marked, and the message says how many. Leaving them out would hide who usually covers that slot. A shift on a closed day or for someone who has left is still left out and counted. The Publish confirmation says how many shifts are in conflict. You could ask for copy to leave conflicting shifts out instead.
- **Availability is three choices per weekday.** Available, unavailable, or set hours. Set hours may run past midnight, such as 5 PM to 1:30 AM. A shift is checked against the day it starts on and, when it runs past midnight, the next day too.
- **Time off is whole days.** A request covers a first and a last day, at most 90 days, and cannot lie wholly in the past. A person cannot hold two pending or approved requests for the same day.
- **Who answers a request.** A manager answers for staff. Only an owner answers a manager's or an owner's request, their own included, so a one-owner business is never stuck. The person who asked can cancel a pending or an approved request. Whoever could have answered can cancel approved time off too.
- **An answer is final except for a cancel.** A declined request cannot be approved later. The person asks again.
- **Staff see no one else's time off or availability.** The team view of a published week shows staff the shifts only. Managers and owners see time off, availability and conflicts.
- **Managers approve from the Time off page.** It opens on Approvals for a manager, with the count in the tab. The count is not yet on the navigation itself, because the navigation has no badge slot. The hook for it exists.
- **The approval queue shows the shifts a request overlaps**, published and draft, before the manager decides, and the confirmation repeats them after an approval.

### Known limits

- A manager cannot enter time off on someone's behalf. The person asks from their own account.
- Two managers who save overlapping shifts for one person in the same instant can both get through without a warning. Both shifts are marked the next time anyone opens the week.
- Changing a note on a shift that is already in conflict asks "Save anyway" again.
- The time-off and availability pages have no place in the navigation of their own. Both live under Time off.

## B8. Tasks and opening and closing checklists

### Things only you can do

- **Tick a checklist on a real phone and on the shop tablet.** The phone tests run in an emulated 390 by 844 Chromium. They prove that every row is a target of 44 px or more, that a tick shows within a frame even when the server takes a second and a half to answer, and that a tick made offline is sent again on reconnect. They cannot prove how the tick feels under a thumb. Run `npm run seed`, then `npm run dev -- --host`, sign in as `staff1@example.com` on a phone on a day the demo gives Teo a shift, and tick the Opening checklist.
- **Watch a real day turn over.** The cron ticks every minute on Cloudflare; the day's checklists, recurring tasks, lapsed trades and expired sessions are handled on every fifth minute. The tests trigger it through the local runtime at chosen instants. On the first deployed night, open Today just after midnight in the business's time zone and check that the new day's checklists are there.

### Choices made for you

- **Checklists are edited by the owner, in Settings.** Settings is the owner's page, so the checklist editor lives there, and the API for checklists allows the owner only. Managers assign tasks and repeating tasks, and see every day's progress in the day view at `/day/<date>`, linked from Today. You could ask for managers to edit checklists too, which needs a page of their own outside Settings.
- **Only people on shift can tick.** Staff may tick items and complete tasks on the day itself and only at a location where they have a published shift. Managers and owners may on any day, which also lets them correct a past day; every tick and untick is in the audit trail with who and when. Someone with no shift sees the checklists read-only, with a sentence saying why.
- **A tick belongs to the first person who ticked.** Two people ticking the same item at once keep the first name. Unticking clears it, whoever ticked it, and the audit record names who had ticked it.
- **The wizard offers Opening and Closing, empty.** With tasks and checklists switched on, the wizard creates an Opening and a Closing checklist at every location, each running every day and with no steps. A checklist with no steps never appears on Today, so nothing shows until the owner adds steps in Settings. The owner can switch either off in the wizard.
- **A checklist runs on chosen weekdays.** It shows on Today only on those days. A closed day still gets its checklists if its weekday is chosen; change the days in Settings for a regular closed day.
- **Today's checklists are made when the day is first needed.** The cron makes them on its first tick after midnight, business time, and opening Today makes them too if the cron has not run yet. Once made, a day keeps its copy: editing a checklist in the afternoon changes tomorrow's, not today's. The editor says so.
- **A removed task stays removed.** Removing one day's copy of a repeating task does not bring it back on the next cron tick. Stopping a repeating task keeps the copies it already made.
- **A task on a shift becomes a whole-day task if the shift is removed.**
- **A tick made offline is held only by the open page.** It shows as "Not saved yet" on the row and is sent again when the connection returns, and every eight seconds meanwhile. Closing the page before then loses it. There is no service worker or offline storage, as the brief asked.

### Known limits

- `npm run perf -- today` reads CPU time the way the week probe does, from the local runtime's process clock, with other builders running on the same machine. Four runs read 6.2, 3.8, 6.5 and 5.2 ms per request against the 8 ms rule, while `/api/health`, which does almost nothing, read 2.7, 4.8, 3.1 and 3.0 ms in the same runs. The route's own share cannot be separated locally. The tick shows within one or two frames: the slowest of twelve read 17.8, 18.6, 17.8 and 32.1 ms in those runs, against the 100 ms rule.
- A closing checklist worked after midnight belongs to the day it started. Staff on an overnight shift cannot tick the previous day's closing list after midnight, because that is a past day for them; a manager can.
- The reorder list does not scroll its container while dragging. Eight to twenty steps fit in the editor; a much longer checklist is reordered with the keyboard or by dragging in two steps.

## B5. Shift trades and cover

### Things only you can do

- **Offer and take a shift on two real phones.** The phone tests run in an emulated 390 by 844 Chromium with two separate browser sessions. They prove that offering is one tap on Offer and one on Offer shift, that taking is one tap on Take shift, and that both buttons are 44 px tall. They cannot show how it feels in the hand. Run `npm run seed`, then `npm run dev -- --host`, sign in as `staff1@example.com` on one phone and `staff2@example.com` on another, offer a shift from Schedule, My shifts, and take it from Trades.
- **Tell people about an answer yourself for now.** The app sends no email or push message. The offer, the acceptance and the manager's answer show on each person's Trades page under My trades, and the Trades entry in the navigation counts the offers a person can take and, for a manager, the trades waiting for them.

### Choices made for you

- **A trade gives a shift away.** A person offers one of their published shifts, by name to one coworker or to anyone free to work it. A coworker takes it, a manager approves, and the shift moves. There is no two-way swap of two shifts; two people who want one make two offers. You could ask for a swap later.
- **Every trade needs a manager's yes.** Taking a shift never moves it by itself. A manager answers trades between staff, and only an owner answers a trade a manager or owner is part of, the same rule as time off.
- **An offer to anyone shows only to people free to work it.** Someone already working then, on approved time off, or outside their availability does not see it. When offering by name, the list holds only coworkers who are free.
- **Staff cannot take a shift that conflicts.** Taking it is refused with the reason, such as "Priya Lark already works 12:00 PM – 8:00 PM on Tuesday, May 4". A conflict that appears after someone took the shift is shown to the manager in the approval queue, and the button reads "Approve anyway". Approving over it is recorded in the audit trail as an override, the same as saving a shift over a conflict.
- **A declined trade is over.** The shift stays with the person who offered it, and both people see the answer and the manager's note. The person can offer it again.
- **The named coworker can turn an offer down.** The offer then ends as declined.
- **The person offering cancels until a manager answers**, and so can whoever could approve it. Cancelled and declined trades stay in My trades for two weeks.
- **An offer ends when its shift starts.** Every page shows it as expired from that moment and nobody can take it. The cron writes the state every five minutes, and a tap on the trade writes it on the spot. The navigation count only reads.
- **One open offer per shift.** Offering a shift that is already on offer is refused until that offer is cancelled.
- **A manager who removes or edits a shift wins.** Removing a shift removes its trades. Any other edit to the shift (its times, day, note or person) ends an open trade as "Shift changed", because the coworker agreed to the shift as it was offered. Both people see it in My trades, and the person can offer the edited shift again at once.

### Known limits

- Only shifts on a published week can be offered, because staff never see a draft.
- A person on two open offers for overlapping shifts can take both. The second approval then shows the manager the double booking before it goes through.

## B9. The shift log

### Things only you can do

- **Fill in a log on a real phone.** The phone tests run in an emulated 390 by 844 Chromium. They prove the number field asks for the decimal keypad (`inputmode="decimal"`), inputs are 16 px on a touch screen so the page does not zoom, the add-time button is at least 44 px tall, and five taps list five times in order on the business clock. Check on an iPhone and an Android phone that the keypad is the numeric one and that the page does not zoom.
- **Decide the business's fields.** The demo has four invented ones. A real deployment starts with none; a manager or owner adds them in Settings or on the Shift log page under Fields.

### Choices made for you

- **Managers define the fields, not only the owner.** The brief has a manager define a field, so the field API allows managers. The editor shows in Settings for the owner and at `/log/fields` for managers, the same component in both places. Checklists stay owner-only as B8 chose.
- **A field's kind never changes, and a field is archived rather than deleted.** That keeps every recorded value readable, and lets a renamed field show its past values under the new name, as the brief asks. Entries therefore do not copy the label they were recorded under. To change a field's kind, archive it and add a new one. An archived field can be restored; its name must not clash with an active field's.
- **Changing a range or making a field required applies from then on.** Values recorded before stay as they were, even outside the new range.
- **An entry belongs to a person's day at a location, not to a shift row.** Removing or moving a shift does not delete what was logged; the day view shows the entry under the person with "No shift on the schedule". Two shifts by one person at one location on one day share one log.
- **Who may write is the checklist rule.** Staff write their own log at a location where they hold a published shift that day, until two hours after it ends, past midnight included. Managers and owners may write or correct anyone's log on any day, through the API; the day view says "corrected by" when someone else last changed a value. The day view itself is read-only in this phase.
- **Required means it cannot be cleared.** Fields save one at a time as staff leave them, so "required" cannot block a whole form. A required field refuses an empty value, and the day view marks it "Missing" until it is filled in.
- **A times field stores the moment of the tap from the phone's clock.** That keeps the true time of a tap made on a slow connection. The Worker refuses a moment more than ten minutes ahead of its own clock. A list holds at most 48 times.
- **The trend is the daily total.** For each day it adds every entry of the field, across people and locations, and draws one column per day with gaps for days with nothing logged. The table under the chart lists the same totals, linked to each day. An average would suit some fields better; that would be a per-field setting.
- **The shift log has its own page for managers,** "Shift log" at the end of the navigation, with the trend and the fields. The day view at `/day/<date>` now opens when either tasks or the shift log is on.

### Known limits

- The trend reads one field at a time, up to 366 days. There is no export to a spreadsheet yet.
- A value typed on Today saves when the person leaves the field. One typed and then lost to a closed page is not kept, unlike a checklist tick.

## B11. Shared store devices and installing to a home screen

### Things only you can do

- **Try it on real hardware before you rely on it.** Emulated browsers cannot show the notch, the home indicator, the status bar colour or how the install feels. Run through the checklist below on one iPhone, one Android phone and the shop's tablet.
- **Keep `SESSION_KEY` safe and do not change it lightly.** PINs are hashed with it as well as sessions. Changing it signs everyone out, signs every shared device out, and makes every PIN stop working until each person sets theirs again.
- **Switch the module on.** Shared devices are off for a new business. Turn on Shared devices in Settings, then each person sets a PIN from the account sheet on their own phone, and a manager opens the app on the tablet, signs in as themselves, and chooses Devices, then Use this browser.

### Real-device checklist

1. iPhone, Safari: open the app, tap Share, then Add to Home Screen. The icon is the app mark and the name under it is the business name. Opened from the home screen there is no address bar, the status bar sits over the app's own header colour in light and dark mode, nothing is under the notch or the Dynamic Island, and the tab bar clears the home indicator.
2. Android, Chrome: the account sheet offers Install the app. After installing, the app opens standalone, the splash screen shows the business name, and the title bar uses the page colour. Check the icon in a round and a squircle launcher mask.
3. Tablet at the counter, portrait and landscape: enrol it, reload, close the browser and reopen it the next day; it is still the shared device. Tick something: the name list and the keypad appear, the on-screen keyboard does not, the keys are easy to hit, and the tick lands under the person who entered the PIN. Tap Done and tick again: it asks again. Leave it a minute after a PIN entry: it asks again.
4. From your phone, remove the tablet under Devices. The tablet's next tap sends it to the sign-in page, signed out completely.
5. A new deploy: open the installed app after a deploy. It shows the new version on the next launch without a manual refresh, because nothing is cached by a service worker.

### Choices made for you

- **A device is enrolled by a signed-in manager or owner, on the device itself.** There are no enrolment codes or links to leak. Enrolling ends the manager's own session on that browser, so the tablet never keeps their rights. A device in daily use stays signed in. One left unused is signed out between 15 and 30 days after it was last used, as personal sessions are.
- **A device is a session of its own kind with the least the brief allows.** It can read Today, the schedule and the handbook for its own location only, and tick checklist items and complete tasks there. After a PIN it also shows and saves that person's own shift log at its location, the same fields and save states as on their phone. Every other route refuses it, whatever role the person who entered a PIN has: the shift log's fields, day view and trend, and every trade route. A manager who enters their PIN on the tablet still cannot reach settings, people, anyone's hours, exports or devices from it.
- **On the tablet everyone has staff rights, managers and owners included.** A manager who enters their PIN can tick, complete and log only what a staff member on shift could: today's items and their own log at that location while they are on shift. To tick something for another day, or correct someone else's log, they use their own phone or computer.
- **Trades are not on the tablet.** Offering, taking, cancelling, declining and approving a shift trade is a personal decision made on one's own phone, so the tablet shows no Trades page or count and the Worker refuses every trade route from it.
- **Someone covering a shift that is not on the schedule gets onto the tablet once a manager publishes a shift for them.** The tablet lists only people on the published schedule at its location today or yesterday, and the shift also opens their log there.
- **One person's unsaved change never becomes the next person's.** Each tick, task completion and log change is sent as the person who made it, the first time and on every retry, and the Worker refuses any change from the tablet that does not name the person acting at that moment. Done with changes still saving asks first: keep working, or finish and lose them. A turn that runs out with changes unsaved drops them, puts each ticked row back to what was saved, and says on the device bar how many of that person's changes were not saved, ticks and log together. A tick that could not be sent is never sent again under the next person, and nothing sent again in the background ever opens the PIN prompt. Typing in a log field counts as activity, so a long note does not end the turn; a minute with no typing and no taps still does.
- **A browser is either the shop's tablet or someone's own, never both.** Nobody can sign in with Google on a browser that is a shared device; the sign-in page says so. If someone did sign in there anyway, their session is ended the next time the tablet is used. When a device is removed or expires, the tablet is signed out completely, so it never falls back to a person's account.
- **To manage the app from the tablet itself, remove its device mode first.** On your own phone or computer, open Devices and remove the tablet. Its next tap lands on the sign-in page, and you can sign in there as yourself. To make it the shop's tablet again afterwards, open Devices on it and choose Use this browser, which signs you out of it.
- **People identify themselves by tapping their name, then entering a PIN.** The tablet lists only active people with a PIN who are on the published schedule at its location today or yesterday, whatever their role. A manager or owner who works there appears like anyone else; one who is not on that location's schedule does not, and the tablet takes no PIN for them. It shows names and nothing else.
- **A PIN entry lasts 60 seconds after the last action**, and Done ends it at once. Within that minute someone else at the counter could act under the same name, so the device shows whose name is in use.
- **A turn ends 20 minutes after the PIN was entered, however busy the person keeps it.** The Worker enforces it, so a stuck key or a page left typing cannot keep a name in use forever. When it happens the device bar says the person's turn reached its 20 minute limit, with an Enter PIN again button; the page stays where it was. Changes not yet accepted at that moment are dropped and counted in the same notice, as at any other turn end, and text still being typed in a log field goes with the person's log. Entering the PIN again starts a new 20 minutes.
- **PINs are 4 to 8 digits, and two people may have the same one.** Runs such as 1234 and repeated digits are refused. The tablet asks for a name before the PIN, so a shared PIN never mixes two people up. The plan asked for a PIN a coworker uses to be refused, but that refusal would let anyone test PINs until they knew every PIN in use, so it was dropped: setting a PIN tells nobody anything about anyone else's. Each person can set their PIN five times in an hour, and every set or removal is recorded in the audit trail with who and when, never the PIN.
- **What a PIN protects, and what it does not.** A PIN is hashed with HMAC-SHA256 under `SESSION_KEY` and a random salt of each person's own. A copy of the database alone reveals no PIN. Anyone with both the database and the key could find every PIN in seconds; no hash that fits the free plan's few milliseconds of CPU could stop that for a 4 digit code. Guessing at the counter is held back by lockouts: five wrong PINs for one name since that person's last right one lock that name for 15 minutes on every device, and ten wrong PINs on one device within 15 minutes, for any names, stop it taking PINs for 15 minutes. Someone entering their own right PIN clears only their own count, never the device's. Lockouts and every PIN entry that works are recorded in the audit trail, with the device.
- **There is no service worker.** Chrome and Safari install the app from the manifest alone, so nothing is cached: no stale schedule, no stale sign-in page, and a new deploy shows on the next launch.
- **Icons are the app's own mark.** They are drawn from `public/icon.svg` by `node scripts/icons.ts`. A business cannot upload its own icon yet. The manifest takes the business name from Settings and the app's light page colour; there is no business colour setting to take.

### Known limits

- The browser tests cannot install the app, show a notch or wait out a real minute. They check the manifest, the meta tags, the layout with notch-sized safe areas supplied by the test, and a PIN entry whose time is moved into the past.
- A device shows today only. A closing shift that runs past midnight finishes yesterday's checklist from a person's own phone, not from the tablet.
- A tick on the tablet with nobody acting asks for the PIN first and shows as ticked once it is entered; closing the prompt leaves the row as it was.
- Text typed into a log field and left there, unsaved, for a whole minute without another key is lost when the turn ends, as it would be if the page were closed. Only changes already committed by leaving the field are counted in the device bar's notice.

## B6. Google Calendar sync

### Things only you can do

- **Make the Google Cloud project and OAuth client for a real deployment.** [google-setup.md](google-setup.md) is the owner's guide, click by click. It asks for two redirect addresses: `/api/auth/google/callback` for sign-in and `/api/calendar/callback` for the calendar connection. The client must have the Google Calendar API switched on.
- **Set the consent screen to "In production".** In "Testing", Google cancels the calendar permission after seven days and the card then asks to reconnect every week. Nothing in the app can do this for you.
- **Expect the "Google hasn't verified this app" screen** when the owner connects. The two calendar scopes are sensitive, so an unverified private app shows it once; the owner clicks Advanced and continues. Verification by Google is not needed for one business's own team. Sign-in for staff asks only for `openid email` and shows no such screen.
- **Check against a real Google account**, which no test here can reach. With a test business: connect, publish a week, and confirm on a phone that each person gets the share email and sees their shifts at the right local times, including a shift past midnight. Edit, move, reassign and delete a shift, and approve a trade, and watch each reach the calendar within a minute or two. Delete one person's calendar in Google Calendar and press Resync. Remove the app at myaccount.google.com/permissions and confirm the card asks to reconnect, then reconnect and see the waiting changes arrive. Disconnect and confirm the app disappears from the account's permissions.
- **Confirm three Google behaviours the fake only imitates**: that an event deleted by the app and inserted again with the same id answers 409 and comes back with an update (it does in Google's documentation); that a calendar the account cannot find answers 404 or 410, which the app treats as gone and makes again, while any 403 that is not a rate limit is treated as a missing permission and shown to the owner; and that revoking one token withdraws all of the app's access to that account, which is why connecting the same account again does not revoke its old token.

### Choices made for you

- **Changes are sent by the cron only, not from the request that made them.** The brief asked for both. On the free plan, work a request does after answering counts against that request's CPU, and the probe measured the extra send at about 6 ms on top of a save (see the report). The cron ticks every minute and each tick sends up to 15 Google calls, so a change reaches Google within a minute or two. The other cron jobs still run every fifth minute, decided from the scheduled time. The busiest tick uses 25 of the 50 subrequests (the count is in `src/worker/cron.ts`). A tick with nothing to send costs one D1 read and no write. You could ask for the request tail back on a paid plan.
- **A change Google keeps refusing stops after ten attempts** (about four hours of backoff). A change waiting on Google being down or rate limiting never stops: it retries at most hourly for as long as the outage lasts and is sent once Google answers, with nobody pressing anything. During an outage the account is paused until the next retry time, so the ticks in between cost one read each. A refusal that waiting cannot fix (a missing permission, a rejected request, an event id Google will not release) shows as **Needs attention** with its reason on the calendar card. A new change to the same shift or person, a reconnect, or Resync tries it again. A shift whose person has no calendar yet waits with its own backoff, or until the calendar is made, so it never holds up anyone else's changes; it stops only if its person's own row has stopped.
- **Settings that every event shows resend by themselves.** Renaming the business or changing its time zone queues every published shift from today on, and renames every calendar for a new business name. Renaming a location or changing its address queues that location's published shifts from today on. Events of past shifts keep the old details: those shifts are over, and rewriting weeks of history would spend Google calls on nothing anyone acts on. Resync rewrites the last four weeks if the owner wants them changed too.
- **Each event's id is made from the shift and the calendar it is in,** so a shift that moves to someone else, or a calendar made again, never reuses an id Google holds in another calendar.
- **Nothing is queued while Google is not connected,** so the outbox cannot grow. Connecting queues every person and every published shift from four weeks ago onwards (`SYNC_HISTORY_DAYS`). A later change to an older shift still syncs. Switching the module off pauses sending; rows wait, at most one per person and shift.
- **Resync rebuilds everything:** it sends every event and every share again, which repairs a calendar someone deleted or changed at Google.
- **The owner's Google account is not shared with itself.** If an owner's email is the connected account, their calendar is simply theirs.
- **A person who leaves loses their calendar:** the app deletes it at Google, so their events go with it. Their shifts stay in the schedule under the removed person. Inviting the same email again brings the same person back with a new calendar and their published shifts. Inviting a different address (the guide's advice when Google refuses an address) makes a new person: a manager moves the upcoming shifts to them, and each published one then syncs to the new calendar.
- **Rotating `TOKEN_KEY` forces a calendar reconnect.** The stored Google token can no longer be read, so the card asks the owner to reconnect. No shift or waiting change is lost; after reconnecting, every person and every published shift from the last four weeks is checked and resent where needed.
- **Connecting a different Google account leaves the previous account's calendars behind.** They stay in that account, still shared with staff and no longer updated, so staff would see a second, stale schedule. The app cannot delete them: it only ever held that account's token, and it gives the token back. Deleting them first was considered and left out: it would need the old token kept beside the new one and a second sending path. Instead the calendar card shows a notice naming the previous account until the owner presses **I deleted them**, and the guide gives the steps.
- **Connecting a different Google account gives the previous account's token back to Google.** A refusal for missing lasting access (`no_refresh`) or for an unticked permission (`scopes`) gives back the token it was handed, unless it belongs to the connected account: a reconnect that fails must leave a working connection working. Either revoke is best effort: a failure does not stop the connection and no token is logged.
- **Calendar names are "Business shifts · Person"**, so the account holding them can tell them apart. Events are titled "Shift at Location", with the location's address, the business name and the shift's note in the description: only what that person already sees in the app.
- **Connecting asks for `openid email` as well as the two calendar scopes,** only to show which account owns the calendars.
- **Disconnecting gives the permission back to Google but leaves the calendars,** still shared and no longer updated. The guide says how to delete them. Deleting dozens of calendars in one request would not fit the free plan's limits.
- **No unpublish exists in the app yet.** When one is added, it queues the week's shifts with `queueWeekIfChanged` after its write, and their events go away by themselves.
- **An email cannot be changed in the app yet.** The sync handles a changed address (it unshares the old one and shares the new one), and a future edit route needs only `queuePersonIfChanged`.

### Known limits

- **A run that crashes just after Google makes a calendar, before the app stores its id, leaves one empty, unshared calendar** in the account. Google gives no way to choose a calendar's id, so this cannot be made idempotent; it needs a crash at that exact moment.
- **The local CPU figures are noisy.** On this machine `/api/health` alone measured between 2 and 11 ms during the runs. The paired measurement of the outbox row is within noise of zero; the absolute save figures sit near the 8 ms line in both states.
