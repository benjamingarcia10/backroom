# Features

Draft. The open decisions at the end are not settled.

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

- A timesheet per pay period is prefilled from the schedule. The employee adjusts actual times and a manager approves.
- Totals per person export to CSV for payroll.
- The app does no wage or payroll math.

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

## Retail modules, optional per business

- Inventory by location, with a movement log for incoming, outgoing, sold, hold and exchange.
- Holds, repairs and special orders with a status and a follow-up date.
- Store credit and gift cards with issued and used balances.
- A cash sales log with deposit reconciliation.

## Not yet verified

- The deploy button can create the database and run its migrations with no manual steps.
- A business can connect Google Calendar in a few clicks. Each deployment needs its own Google authorisation.

## Open decisions

1. First release scope. The recommendation is everything except the retail modules first, then the retail modules as a second release.
2. How hours are recorded. The recommendation is the prefilled timesheet. The alternative is clock in and clock out on a shared device.
