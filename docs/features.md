# Features

First release scope, agreed on 2026-12-13. The retail modules are deferred and described in [retail-modules.md](retail-modules.md). The build plan is in [plan.md](plan.md).

## Schedule

- A manager builds the week on a grid from reusable shift templates.
- A manager can copy a previous week, then publish. Staff see a schedule only after it is published.
- The app calculates hours and flags conflicts with time off, availability and double bookings.
- Each person has a "my shifts" view. Everyone has a "who is working" view by day and week.
- Special days carry their own hours and a label, such as holiday hours or a closure.

## Time off and availability

- Staff set recurring availability by weekday.
- Staff request time off. A manager approves or declines. Approved time off blocks scheduling.

## Trades and cover

- A person offers a shift to a named coworker or to anyone eligible.
- A coworker accepts, then a manager approves. The schedule and calendars update on approval.

## Hours

- Hours come from the published schedule. The app adds up each person's shifts per pay period.
- When a manager edits a shift after the fact, the hours change with it. The shift is the only record of time worked.
- Totals per person export to CSV for payroll.
- The app does no wage or payroll math.
- Clock in and clock out is a possible later feature. See "Later" below.

## Tasks and checklists

- A manager assigns tasks to a shift or a day. Staff tick them off. The app records who and when.
- Opening and closing checklists are templates that create a fresh run each day.
- Recurring tasks repeat by weekday.

## Shift log

- Each business defines its own log fields, such as counts, timestamps or notes.
- Staff fill the log during the shift. Managers see it per day and as trends.

## Announcements and handbook

- A manager posts announcements, pinned or dated. Staff acknowledge them, and the manager sees who has read each one.
- The handbook holds procedures and policies as editable pages.

## Google Calendar sync

- The business's Google account owns one calendar per employee, shared read-only with that employee.
- Every publish, edit, trade and removal reaches the calendar. Sync is one-way and retries safely after a failure.

## People and access

- Roles are owner, manager and staff. Invites go by email.
- Sign-in uses Google.
- A shared-device mode keeps a store tablet signed in, with each person identified by a short PIN.

## Setup and reuse

- A first-run wizard collects the business name, locations, hours, roles, shift templates and which modules to turn on.
- A business can have several locations.
- A spreadsheet importer loads existing history.
- Deployment is a "Deploy to Cloudflare" button plus the wizard.

## Later

- Retail modules. Inventory, holds and repairs, store credit, and a cash sales log. See [retail-modules.md](retail-modules.md).
- Clock in and clock out on a shared device. Actual times would then replace scheduled times in the hours report. Until then the schedule is the source for hours.

## Decisions

1. The first release is everything above "Later". The retail modules get their own design pass.
2. Hours are calculated from scheduled shifts. A later edit to a shift updates the hours.
3. Each business runs its own deployment in its own Cloudflare account.
4. Sign-in uses Google, with the same Google Cloud project that Calendar sync uses.
