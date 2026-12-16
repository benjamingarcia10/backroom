/**
 * Every fixed local port the repo binds or connects to. Nothing else may hold a port literal.
 *
 * BACKROOM_PORT_OFFSET moves all of them together, so checks run from several
 * worktrees at once do not collide. Give each worktree its own offset.
 */
const raw = process.env.BACKROOM_PORT_OFFSET?.trim()
const offset = raw ? Number(raw) : 0

if (!Number.isInteger(offset) || offset < 0) {
  throw new Error(`BACKROOM_PORT_OFFSET must be a whole number of 0 or more, not "${raw}".`)
}

export const PORT_OFFSET = offset

/** The built app that `npm run e2e` serves. */
export const E2E_APP_PORT = 4317 + offset
/** The fake Google server beside the browser tests, and the default for `npm run fake-google`. */
export const FAKE_GOOGLE_PORT = 5199 + offset
/** The app the shell perf probe serves. */
export const PERF_SHELL_PORT = 4327 + offset
/** The app the auth perf probe serves. */
export const PERF_AUTH_PORT = 4328 + offset
/** The app the week perf probe serves. */
export const PERF_WEEK_PORT = 4329 + offset
/** The app the announcements and handbook perf probe serves. */
export const PERF_COMMS_PORT = 4330 + offset
/** The app the hours perf probe serves. */
export const PERF_HOURS_PORT = 4334 + offset
/** The app the today perf probe serves. */
export const PERF_TODAY_PORT = 4331 + offset
/** The app the trade perf probe serves. */
export const PERF_TRADE_PORT = 4332 + offset

/** The app the shift log trend perf probe serves. */
export const PERF_TREND_PORT = 4333 + offset
/** The app the calendar sync perf probe serves. */
export const PERF_SYNC_PORT = 4336 + offset
/** The app the fresh-clone command check serves. */
export const FRESH_CLONE_PORT = 4337 + offset
/** The Vite dev server behind `npm run dev`. */
export const DEV_PORT = 5173 + offset
/** The Worker inspector that the Cloudflare Vite plugin opens. Its own default is 9229. */
export const INSPECTOR_PORT = 9229 + offset
/** The app the PIN perf probe serves. */
export const PERF_PIN_PORT = 4335 + offset
/** The app the schedule import perf probe serves. */
export const PERF_IMPORT_PORT = 4338 + offset
/** The app the pulse perf probe serves. */
export const PERF_PULSE_PORT = 4339 + offset
