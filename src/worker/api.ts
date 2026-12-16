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
 * Every API route is mounted here, one line each. The database's owner check
 * runs first, then the guard, which holds each route to the access it declared with `allow(...)`.
 */
export const api = router()
  .basePath('/api')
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
