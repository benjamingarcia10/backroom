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
