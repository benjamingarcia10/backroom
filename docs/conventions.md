# Conventions for builders

Read this before adding to the app. Each convention names the one place to add a thing.

## Toolchain

- Node 24 or later. Scripts run as native TypeScript, with no tsx.
- Wrangler with `wrangler.jsonc`. `@cloudflare/vite-plugin` stays on 1.x, because 2.x requires a `cf` project, and the deploy button ignores the `deploy` script and secret prompts for `cf` projects.
- Lint is oxlint. Tests are Vitest 5 with `@cloudflare/vitest-plugin`. Browser tests are Playwright on Chromium.
- `database_id` is omitted from `wrangler.jsonc` on purpose, for the deploy button.

## Add a route

- Create `src/worker/routes/<name>.ts` that exports `router().get(...)`, using `router` from `src/worker/app.ts`.
- Add one `.route('/<name>', x)` line in `src/worker/index.ts`.
- Put response types in `src/shared/api.ts`.
- Get the database with `database(c.env)` from `src/worker/db/client.ts`.
- Validate every request body with Zod at the route.

## Add a page

- Create `src/app/pages/<Name>Page.tsx` with a default export that starts with `<PageHeader>`.
- Add one entry in `src/app/shell/nav.ts` with `id`, `label`, `icon`, `path`, `minRole`, `module` and `load`. That entry drives the sidebar, the phone tabs, the More page and the router.
- The router mounts each entry at `path/*`, so sub-routes live inside the page.
- The first four visible entries are the phone tabs.
- Routes outside the navigation go in `src/app/routes.tsx`.

## User interface

- Import shared components from `src/app/ui/index.ts`.
- Use tokens from `src/app/styles/tokens.css` only. Use CSS modules and unprefixed properties.
- Put hover rules inside `@media (hover: hover) and (pointer: fine)`.
- The layout breakpoint is the literal 900px.
- In `Dialog` and `Sheet`, mark the initial focus with `data-autofocus`. React `autoFocus` does not work there.
- Fetch data with `api()` from `src/app/lib/api.ts` and TanStack Query.
- `/dev/ui` shows every shared component. Add new shared components to it.

## Add a migration

- Add `migrations/000N_<name>.sql` and mirror it in `src/worker/db/schema.ts`.
- Tests apply every migration through `env.TEST_MIGRATIONS`. Storage is isolated per test file, not per test.

## Add seed data

- Extend `Fixture` in `scripts/fixtures/types.ts`, add data to `scripts/fixtures/demo.ts`, and append upserts in `statements()` in `scripts/seed.ts`.
- Use fixed ids, upserts only, and `example.com` emails. Never use a real person or business.

## Extend the fake Google server

- Add state to `State` and one entry to `routes` in `scripts/fake-google.ts`. It listens on port 5199.
- Tests read `/_state` and POST `/_reset`.

## Add tests

- Worker tests go in `test/worker/`. Command checks go in `test/commands/` and use `scripts/lib/run.ts`.
- Browser tests go in `e2e/b<n>-<slug>.spec.ts`. Import `test`, `expect` and `shellReady` from `e2e/support/test.ts`.
- A browser test fails on any console error unless `allowedConsoleErrors` is set.
- Both projects, `laptop` and `phone`, run every spec. Skip one with `({ isMobile }) => ...`.
- The browser test server is the built app on port 4317 with a fresh `.wrangler/e2e` database seeded with the demo fixture. All tests share that database and run with one worker, so each test creates what it needs and does not depend on another test's leftovers.
- `contrastFailures(page)` in `e2e/support/contrast.ts` checks text contrast.
- `REVIEW_SHOTS=1 npm run e2e -- <spec>` writes review screenshots to `docs/review/`.

## Add a perf probe

- Add `scripts/perf/<name>.ts` that exports a `Probe`, and list it in `scripts/perf.ts`.

## Local state

- `BACKROOM_STATE_DIR` or `--persist-to` points dev, preview, migrate and seed at another local D1.
