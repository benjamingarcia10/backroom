import type { ApiError } from '../shared/api.ts'
import { router } from './app.ts'
import { runCronJobs } from './cron.ts'
import { bootstrap } from './routes/bootstrap.ts'
import { health } from './routes/health.ts'

/** Every API route is mounted here, one line each. */
const app = router()
  .basePath('/api')
  .route('/health', health)
  .route('/bootstrap', bootstrap)

app.notFound((c) => {
  const body: ApiError = { error: { code: 'not_found', message: `No route for ${c.req.method} ${c.req.path}` } }
  return c.json(body, 404)
})

app.onError((error, c) => {
  console.error(
    JSON.stringify({
      message: 'request failed',
      method: c.req.method,
      path: c.req.path,
      error: error instanceof Error ? error.message : String(error),
    }),
  )
  const body: ApiError = { error: { code: 'internal', message: 'Something went wrong. Try again.' } }
  return c.json(body, 500)
})

export default {
  fetch: app.fetch,
  async scheduled(controller, env) {
    await runCronJobs(env, new Date(controller.scheduledTime))
  },
} satisfies ExportedHandler<Env>
