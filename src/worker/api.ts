import { bodyLimit } from 'hono/body-limit'
import { refuse, router } from './app.ts'
import { guard } from './auth/guard.ts'
import { ownership } from './deployment.ts'
import { announcements } from './routes/announcements.ts'
import { auth } from './routes/auth.ts'
import { availability } from './routes/availability.ts'
import { calendar } from './routes/calendar.ts'
import { bootstrap } from './routes/bootstrap.ts'
import { handbook } from './routes/handbook.ts'
import { health } from './routes/health.ts'
import { hours } from './routes/hours.ts'
import { importer } from './routes/import.ts'
import { log } from './routes/log.ts'
import { people } from './routes/people.ts'
import { pulse } from './routes/pulse.ts'
import { schedule } from './routes/schedule.ts'
import { settings } from './routes/settings.ts'
import { setup } from './routes/setup.ts'
import { tasks } from './routes/tasks.ts'
import { timeoff } from './routes/timeoff.ts'
import { trades } from './routes/trades.ts'
import { workplace } from './routes/workplace.ts'
import { device, devices } from './routes/devices.ts'
import { pin } from './routes/pin.ts'
import { manifest } from './routes/manifest.ts'

/**
 * The longest body a route takes is a handbook page of 100,000 characters.
 * JSON spends at most six bytes on one character, so the page, its title and
 * its keys fit under this with room to spare. Import keeps its own tighter cap.
 */
const MAX_BODY_BYTES = 640 * 1024

/** An API answer is data, never a page: nothing in it may run, load or be framed. */
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
}

/**
 * Every API route is mounted here, one line each. Every answer gets the
 * security headers and every body the size cap. Then the database's owner check
 * runs, then the guard, which holds each route to the access it declared with `allow(...)`.
 */
export const api = router()
  .basePath('/api')
  .use('*', async (c, next) => {
    await next()
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.res.headers.set(name, value)
  })
  .use(
    '*',
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => refuse(c, 413, 'too_large', 'That is too much to send at once. Make it shorter and try again.'),
    }),
  )
  .use('*', ownership)
  .use('*', guard)
  .route('/health', health)
  .route('/bootstrap', bootstrap)
  .route('/pulse', pulse)
  .route('/auth', auth)
  .route('/setup', setup)
  .route('/workplace', workplace)
  .route('/settings', settings)
  .route('/people', people)
  .route('/schedule', schedule)
  .route('/announcements', announcements)
  .route('/handbook', handbook)
  .route('/hours', hours)
  .route('/timeoff', timeoff)
  .route('/availability', availability)
  .route('/tasks', tasks)
  .route('/trades', trades)
  .route('/log', log)
  .route('/devices', devices)
  .route('/device', device)
  .route('/pin', pin)
  .route('/manifest', manifest)
  .route('/calendar', calendar)
  .route('/import', importer)

api.notFound((c) => refuse(c, 404, 'not_found', `No route for ${c.req.method} ${c.req.path}`))

api.onError((error, c) => {
  console.error(
    JSON.stringify({
      message: 'request failed',
      method: c.req.method,
      path: c.req.path,
      error: error instanceof Error ? error.message : String(error),
    }),
  )
  return refuse(c, 500, 'internal', 'Something went wrong. Try again.')
})
