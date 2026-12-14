import { deleteExpiredSessions } from './auth/session.ts'

export interface CronJob {
  name: string
  run(env: Env, scheduledTime: Date): Promise<void>
}

/** Every job runs on each five-minute tick. Add a job here to schedule it. */
const jobs: CronJob[] = [{ name: 'delete expired sessions', run: deleteExpiredSessions }]

export async function runCronJobs(env: Env, scheduledTime: Date): Promise<void> {
  for (const job of jobs) {
    try {
      await job.run(env, scheduledTime)
    } catch (error) {
      // One failing job must not starve the jobs after it.
      console.error(
        JSON.stringify({
          message: 'cron job failed',
          job: job.name,
          error: error instanceof Error ? error.message : String(error),
        }),
      )
    }
  }
}
