# How the plan is executed

The operator changed the execution mode on 2026-12-13. This page overrides the pull request steps in [plan.md](plan.md). The build order, the files, the build boxes and the checks in the plan still apply.

## What changed

- Each phase B1 to B12 lands as direct commits on `main`. There are no pull requests and no per-phase review stops.
- The ten live lanes of each phase become Playwright tests in `e2e/`, named `b<n>-<slug>.spec.ts`. Each runs at a laptop size and a phone size where the lane names one.
- The operator reviews once, at the end, from `docs/handoff.md`.
- Anything only the operator can do is written to `docs/handoff.md` and does not stop the build.

## Gates for every phase

A phase is done when all of these pass at its last commit.

- `npm run lint`
- `npm run typecheck`
- `npm test`
- `npm run build`
- `npm run e2e`, which runs every phase's browser tests, not only the new ones
- `npx wrangler deploy --dry-run`

## Rules that still hold

- No commit contains a real person's name, email, phone number or a real business's records. Fixtures use invented people.
- Nothing about one business lives in the code.
- Builders load the `ui-ux-pro-max`, `apple-design` and `modern-web-guidance` skills before page work, and the `mobile-native` skill before phone layouts.
