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
