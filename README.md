# Backroom

Staff operations for a small business, in one app that the business deploys to its own Cloudflare account.

Backroom replaces the shared spreadsheet that most small shops run on. It covers the schedule, time off, shift trades, hours, daily tasks, opening and closing checklists, a shift log, announcements and a handbook. Shifts sync to each employee's Google Calendar.

## Deploy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/benjamingarcia10/backroom)

The button copies this repository into your GitHub account, creates the database in your Cloudflare account, applies its migrations, asks for the five secrets below and deploys. Each business gets its own deployment and owns its data. [docs/deploy.md](docs/deploy.md) walks through it, and through the terminal way below.

A second copy on the same Cloudflare account needs a **new database name** on Cloudflare's setup page, not only a new Worker name. A copy pointed at another copy's database is stopped: its build refuses to touch a database marked for another copy, and a Worker that reaches one anyway opens nothing, while the first copy carries on untouched.

Make a new `SESSION_KEY` and `TOKEN_KEY` for every copy, 32 characters or more each, and never reuse them from another copy. A copy whose key is missing, shorter, or an example value serves nothing. Changing `SESSION_KEY` later is done only with `npm run setup -- --name <this-copy-name> --new-session-key`; see [docs/deploy.md](docs/deploy.md), "A new SESSION_KEY".

| Secret | What it is |
| --- | --- |
| `OWNER_EMAIL` | The Google account email of the business owner. Only this account can run the first-time setup. |
| `GOOGLE_CLIENT_ID` | The OAuth client ID from your Google Cloud project. |
| `GOOGLE_CLIENT_SECRET` | The OAuth client secret that belongs to the client ID. |
| `SESSION_KEY` | A random string of 32 characters or more that protects sign-in and PINs. Make one with a password manager's generator or `openssl rand -hex 32`. |
| `TOKEN_KEY` | A second random string of 32 characters or more that locks the stored Google Calendar permission. |

The Google client ID and secret come from a Google Cloud project you make once. [docs/google-setup.md](docs/google-setup.md) walks through every click, including the Calendar sync settings.

To set up from a terminal instead, clone the repository and run `npm ci`, `npx wrangler login` and `npm run setup`. It asks for a name for this copy (`backroom` by default), creates the database, applies the migrations, asks for what only you know, makes the random keys and deploys. It never asks which database to use: it reads that from Cloudflare. It is safe to run again; another name makes a separate copy. `npm run rehearse -- <your address>` then checks the deployment and reads its real CPU times.

If you publish your own copy of this repository, run `npm run deploy-button -- https://github.com/<you>/backroom` once so the button above points at it.

To bring in the schedule you kept in a spreadsheet, see [docs/import.md](docs/import.md).

## Run it locally

You need Node.js 24 or newer.

```sh
npm ci
npm run dev-vars
npm run db:migrate:local
npm run seed -- --fixture demo
npm run dev
```

`npm run dev-vars` makes `.dev.vars` with a `SESSION_KEY` and `TOKEN_KEY` made at random on your computer (`npm run dev` runs it too). `npm run dev` prints a local URL. Open it to see the sign-in page. `GET /api/health` on the same address answers `{"ok":true,"migrations":14}`, one for each file in `migrations/`.

Sign-in uses a fake Google on your computer, which `npm run dev` starts for you. Press Continue with Google and choose who to be. No password exists.

- With the seed step, you get Maple & Finch, an invented shop with two locations and six invented people. Choose `owner@example.com`, `manager@example.com` or `staff1@example.com` to see the app as each role.
- Without the seed step, you get a deployment nobody has set up. Choose `owner@example.com`, the `OWNER_EMAIL` in `.dev.vars`, to walk through the setup wizard.

To use the real Google instead, remove `GOOGLE_API_BASE` from `.dev.vars` and put your own OAuth client there.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs the Worker and the app locally with live reload. Makes `.dev.vars` first if it is missing. |
| `npm run dev-vars` | Makes `.dev.vars` for local development, with random keys of its own. Keeps a file that is fine. |
| `npm run build` | Builds the app and the Worker into `dist/`. |
| `npm run lint` | Checks the code with oxlint. |
| `npm run typecheck` | Generates the Worker's binding types and type-checks everything. |
| `npm test` | Runs the Worker tests against a real local D1, then the command checks. |
| `npm run e2e` | Runs the browser tests at a laptop size and a phone size. It starts its own servers and a fresh database. |
| `npm run perf -- shell` | Measures the first load and fails when it is over budget. |
| `npm run perf -- auth` | Measures the sign-in callback and a signed-in request, and fails when either is over budget. |
| `npm run db:migrate:local` | Applies new migrations to the local database. |
| `npm run db:migrate` | Applies new migrations to the deployed database. |
| `npm run seed -- --fixture demo` | Loads the invented demo business into the local database. |
| `npm run fake-google` | Starts the local stand-in for Google sign-in and Calendar. |
| `npm run deploy` | Builds, migrates the deployed database and deploys, after printing which Worker and which database. `-- --name <name>` (or an exported `BACKROOM_NAME`) updates a named copy; with named copies from `npm run setup` and no name, it asks which. It reads the copy's database from Cloudflare and never asks for it. Never use a bare `npx wrangler deploy`: it uploads whatever was built last. |
| `npm run setup` | Sets up a new deployment on your Cloudflare account. `-- --name <name>` names the copy; `-- --dry-run` lists the steps and touches nothing; `-- --name <name> --new-session-key` replaces a copy's `SESSION_KEY` on purpose. `--database <database>` is a last resort for a copy whose binding Cloudflare will not show ([docs/deploy.md](docs/deploy.md)). |
| `npm run rehearse -- <address>` | Checks a deployment, names the database it uses, and prints the CPU time Cloudflare reports for each route. |
| `npm run deploy-button -- <repository>` | Points the README's Deploy to Cloudflare button at your public copy. |
| `npm run perf -- import` | Measures previewing and importing 750 rows of schedule history. |

## Status

Every phase of the first release is built: the schedule, time off, trades, hours, tasks and checklists, the shift log, announcements, the handbook, Google Calendar sync, shared store devices, and importing schedule history. Nothing has been deployed to a real account yet; [docs/handoff.md](docs/handoff.md) is the operator's list, in order.

- [docs/features.md](docs/features.md) lists the first release scope.
- [docs/architecture.md](docs/architecture.md) explains the design.
- [docs/plan.md](docs/plan.md) is the build plan, and [docs/execution.md](docs/execution.md) says how it is run.
- [docs/retail-modules.md](docs/retail-modules.md) records the inventory, holds, store credit and cash log modules that come later.

## Design constraints

- One deployment per business, on Cloudflare Workers with a D1 database. Each business owns its data.
- Nothing about any one business lives in the code. Locations, roles, shift templates, checklists and log fields are data that a first-run wizard collects.
- Setup is a deploy button plus the wizard, and the same steps work for every new business.
- Modules are switches, so a business turns on only what it uses.
- The app works on a laptop and on a phone.

## License

[MIT](LICENSE)
