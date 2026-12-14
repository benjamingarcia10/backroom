# Backroom

Staff operations for a small business, in one app that the business deploys to its own Cloudflare account.

Backroom replaces the shared spreadsheet that most small shops run on. It covers the schedule, time off, shift trades, hours, daily tasks, opening and closing checklists, a shift log, announcements and a handbook. Shifts sync to each employee's Google Calendar.

## Status

Planning. No code yet.

- [docs/features.md](docs/features.md) lists the first release scope.
- [docs/architecture.md](docs/architecture.md) explains the design.
- [docs/plan.md](docs/plan.md) is the build plan, as 12 pull requests.
- [docs/retail-modules.md](docs/retail-modules.md) records the inventory, holds, store credit and cash log modules that come later.

## Design constraints

- One deployment per business, on Cloudflare Workers with a D1 database. Each business owns its data.
- Nothing about any one business lives in the code. Locations, roles, shift templates, checklists and log fields are data that a first-run wizard collects.
- Setup is a deploy button plus the wizard, and the same steps work for every new business.
- Modules are switches, so a business turns on only what it uses.
- The app works on a laptop and on a phone.
