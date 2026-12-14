import { deleteExpiredSessions } from './auth/session.ts'
import { drainOutbox } from './calendar/outbox.ts'
import { endTradesOnTick } from './schedule/trade.ts'
import { prepareToday } from './tasks/day.ts'

export interface CronJob {
  name: string
  run(env: Env, scheduledTime: Date): Promise<void>
}

/**
 * Every job runs on each five-minute tick. Add a job here to schedule it.
 * A job must be safe to run again for the same moment, because a tick can be
 * retried and the next tick repeats most of the work.
 */
const jobs: CronJob[] = [
  { name: 'delete expired sessions', run: deleteExpiredSessions },
  { name: "prepare today's checklists and recurring tasks", run: prepareToday },
  { name: 'end trades whose shift has started or changed', run: endTradesOnTick },
  { name: 'send calendar changes to Google', run: async (env, scheduledTime) => void (await drainOutbox(env, { now: scheduledTime })) },
]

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
