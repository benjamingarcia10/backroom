import type { MiddlewareHandler } from 'hono'
import { DATABASE_CLAIMED, DATABASE_CLAIMED_MESSAGE, deploymentFingerprint, MISSING_KEY, MISSING_KEY_MESSAGE } from '../shared/fingerprint.ts'
import { refuse, type AppEnv } from './app.ts'

/**
 * The keys this isolate has already seen own their database. Only a match is
 * remembered: a refused Worker asks again on its next request, so a database
 * re-bound to its key (`npm run setup -- --new-session-key`) is served as soon
 * as that is done.
 */
const owners = new Set<string>()

/** `owned`: serve. `claimed`: another copy's key made the stored fingerprint. `missing_key`: this copy has no SESSION_KEY, so it can hold nothing. */
export type Standing = 'owned' | 'claimed' | 'missing_key'

/**
 * Whether this Worker may use its database. The first Worker to ask claims a
 * database that has no fingerprint; the insert and the read are one batch, so
 * of two first requests at once exactly one fingerprint is stored and both
 * read the same one back. Costs one HMAC and one D1 round trip the first time
 * in an isolate, and nothing after. A copy with no SESSION_KEY is refused
 * without reading anything: the setup script and the button both set the key
 * before the first request, and local development reads it from .dev.vars.
 */
export async function standing(env: Pick<Env, 'DB' | 'SESSION_KEY'>): Promise<Standing> {
  if (!env.SESSION_KEY) return 'missing_key'
  if (owners.has(env.SESSION_KEY)) return 'owned'
  const fingerprint = await deploymentFingerprint(env.SESSION_KEY)
  try {
    const [, stored] = await env.DB.batch<{ fingerprint: string }>([
      env.DB.prepare('INSERT INTO deployment (id, fingerprint) VALUES (1, ?) ON CONFLICT (id) DO NOTHING').bind(fingerprint),
      env.DB.prepare('SELECT fingerprint FROM deployment WHERE id = 1'),
    ])
    if (stored?.results[0]?.fingerprint !== fingerprint) return 'claimed'
    owners.add(env.SESSION_KEY)
    return 'owned'
  } catch (error) {
    // Not migrated yet, so there is nothing to protect. Not remembered: the next request claims it once migrated.
    if (error instanceof Error && error.message.includes('no such table: deployment')) return 'owned'
    throw error
  }
}

export async function ownsDatabase(env: Pick<Env, 'DB' | 'SESSION_KEY'>): Promise<boolean> {
  return (await standing(env)) === 'owned'
}

/**
 * Runs before everything else under /api. A page the browser navigates to,
 * such as a Google sign-in or Calendar callback, is sent to the app, whose
 * own request then shows the explanation; anything else gets the refusal.
 * Neither names any detail of the database or of the copy that owns it.
 */
export const ownership: MiddlewareHandler<AppEnv> = async (c, next) => {
  const result = await standing(c.env)
  if (result === 'owned') return next()
  const navigating = c.req.header('sec-fetch-mode') === 'navigate' || (c.req.header('accept') ?? '').includes('text/html')
  if (navigating && c.req.method === 'GET') return c.redirect('/', 302)
  return result === 'claimed' ? refuse(c, 409, DATABASE_CLAIMED, DATABASE_CLAIMED_MESSAGE) : refuse(c, 503, MISSING_KEY, MISSING_KEY_MESSAGE)
}
