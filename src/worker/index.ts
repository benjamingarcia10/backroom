import { api } from './api.ts'
import { TAIL_CALLS, drainOutbox, mayQueueCalendarRows } from './calendar/outbox.ts'
import { runCronJobs } from './cron.ts'

export default {
  async fetch(request, env, ctx) {
    const response = await api.fetch(request, env, ctx)
    // A change that queued calendar rows is sent after the answer has gone, so it shows within seconds, not at the next tick.
    if (response.ok && mayQueueCalendarRows(request)) {
      ctx.waitUntil(
        drainOutbox(env, { calls: TAIL_CALLS }).catch((error: unknown) =>
          console.error(JSON.stringify({ message: 'calendar sync failed', error: error instanceof Error ? error.message : String(error) })),
        ),
      )
    }
    return response
  },
  async scheduled(controller, env) {
    await runCronJobs(env, new Date(controller.scheduledTime))
  },
} satisfies ExportedHandler<Env>
