import { deleteExpiredSessions } from './auth/session.ts'
import { drainOutbox } from './calendar/outbox.ts'
import { standing } from './deployment.ts'
import { endTradesOnTick } from './schedule/trade.ts'
import { prepareToday } from './tasks/day.ts'

export interface CronJob {
  name: string
  /** The job runs on ticks whose scheduled minute is a multiple of this. */
  everyMinutes: 1 | 5
  run(env: Env, scheduledTime: Date): Promise<void>
}

/**
 * The cron ticks every minute. Add a job here to schedule it. A job must be
 * safe to run again for the same moment, because a tick can be retried and
 * the next tick repeats most of the work.
 *
 * The free plan allows 50 subrequests a tick, and each D1 round trip and each
 * Google call is one. The busiest tick is a fifth minute with a full calendar
 * send: 6 for the other jobs (1 for sessions, 2 for today, 3 for trades when
 * one ends), 4 D1 round trips for the calendar and its 15 Google calls (the
 * token refresh among them), 25 in all, and one more for the owner check on
 * the first tick an isolate runs.
 */
const jobs: CronJob[] = [
  { name: 'delete expired sessions', everyMinutes: 5, run: deleteExpiredSessions },
  { name: "prepare today's checklists and recurring tasks", everyMinutes: 5, run: prepareToday },
  { name: 'end trades whose shift has started or changed', everyMinutes: 5, run: endTradesOnTick },
  { name: 'send calendar changes to Google', everyMinutes: 1, run: async (env, scheduledTime) => void (await drainOutbox(env, { now: scheduledTime })) },
]

export async function runCronJobs(env: Env, scheduledTime: Date): Promise<void> {
  // A copy bound to another copy's database must not write a row, least of all mark its calendar for a reconnect.
  const result = await standing(env)
  if (result !== 'owned') {
    console.error(JSON.stringify({ message: result === 'claimed' ? 'cron skipped: this copy’s SESSION_KEY is not the one its database is bound to' : 'cron skipped: SESSION_KEY or TOKEN_KEY is missing, too short or an example value' }))
    return
  }
  // From the scheduled time, not a count kept in memory, so a retried or skipped tick decides the same way.
  const minute = Math.floor(scheduledTime.getTime() / 60_000)
  for (const job of jobs.filter((each) => minute % each.everyMinutes === 0)) {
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
