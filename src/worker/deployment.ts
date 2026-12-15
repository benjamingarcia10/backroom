import type { MiddlewareHandler } from 'hono'
import { DATABASE_CLAIMED, DATABASE_CLAIMED_MESSAGE, deploymentFingerprint } from '../shared/fingerprint.ts'
import { refuse, type AppEnv } from './app.ts'

/**
 * The keys this isolate has already seen own their database. Only a match is
 * remembered: a refused Worker asks again on its next request, so a database
 * re-bound to its key (`npm run setup -- --new-session-key`) is served as soon
 * as that is done.
 */
const owners = new Set<string>()

/**
 * Whether this Worker may use its database. The first Worker to ask claims a
 * database that has no fingerprint; the insert and the read are one batch, so
 * of two first requests at once exactly one fingerprint is stored and both
 * read the same one back. Costs one HMAC and one D1 round trip the first time
 * in an isolate, and nothing after. A copy with no SESSION_KEY reads the
 * database each time and is let in only while nobody holds it.
 */
export async function ownsDatabase(env: Pick<Env, 'DB' | 'SESSION_KEY'>): Promise<boolean> {
  if (env.SESSION_KEY && owners.has(env.SESSION_KEY)) return true
  const select = env.DB.prepare('SELECT fingerprint FROM deployment WHERE id = 1')
  try {
    if (!env.SESSION_KEY) {
      // A copy with no key yet, such as a clone before .dev.vars, can claim nothing; it may only use a database nobody holds.
      return (await select.all<{ fingerprint: string }>()).results.length === 0
    }
    const fingerprint = await deploymentFingerprint(env.SESSION_KEY)
    const [, stored] = await env.DB.batch<{ fingerprint: string }>([
      env.DB.prepare('INSERT INTO deployment (id, fingerprint) VALUES (1, ?) ON CONFLICT (id) DO NOTHING').bind(fingerprint),
      select,
    ])
    const owned = stored?.results[0]?.fingerprint === fingerprint
    if (owned) owners.add(env.SESSION_KEY)
    return owned
  } catch (error) {
    // Not migrated yet, so there is nothing to protect. Not remembered: the next request claims it once migrated.
    if (error instanceof Error && error.message.includes('no such table: deployment')) return true
    throw error
  }
}

/** Runs before everything else under /api. The refusal names no detail of the database or of the copy that owns it. */
export const ownership: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!(await ownsDatabase(c.env))) return refuse(c, 409, DATABASE_CLAIMED, DATABASE_CLAIMED_MESSAGE)
  await next()
}
