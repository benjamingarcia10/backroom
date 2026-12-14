import { api } from './api.ts'
import { runCronJobs } from './cron.ts'

export default {
  fetch: api.fetch,
  async scheduled(controller, env) {
    await runCronJobs(env, new Date(controller.scheduledTime))
  },
} satisfies ExportedHandler<Env>
