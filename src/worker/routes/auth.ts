import { eq, sql } from 'drizzle-orm'
import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import type { SignInError } from '../../shared/api.ts'
import { router, type AppEnv } from '../app.ts'
import { audit } from '../audit.ts'
import { appCookie } from '../auth/cookies.ts'
import { base64Url, fromBase64Url } from '../auth/encoding.ts'
import { deviceToken } from '../auth/device.ts'
import { beginSignIn, completeSignIn } from '../auth/google.ts'
import { allow } from '../auth/guard.ts'
import { createSession, endSession } from '../auth/session.ts'
import { database, type Database } from '../db/client.ts'
import { business, person } from '../db/schema.ts'
import { nextPersonState } from '../people/state.ts'

const PENDING_COOKIE = 'backroom_signin'
const PENDING_SECONDS = 600

const pendingSchema = z.object({
  state: z.string(),
  verifier: z.string(),
  nonce: z.string(),
  returnTo: z.string(),
})

function callbackUrl(c: Context): string {
  return `${new URL(c.req.url).origin}/api/auth/google/callback`
}

/**
 * An absolute URL on this site, so the sign-in link cannot be used to send someone elsewhere.
 * Absolute, because a relative path can normalize to `//host`, which a browser reads as another site.
 */
function safeReturnUrl(c: Context, value: string | undefined): string {
  const origin = new URL(c.req.url).origin
  const url = URL.parse(value ?? '/', origin)
  return url?.origin === origin ? `${origin}${url.pathname}${url.search}${url.hash}` : `${origin}/`
}

function pendingCookie(c: Context) {
  // Lax, because the browser arrives at the callback from Google's site.
  return appCookie(c, PENDING_COOKIE, 'Lax')
}

function backToSignIn(c: Context, error: SignInError) {
  return c.redirect(`/sign-in?error=${error}`, 302)
}

function nameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? email
  return local.charAt(0).toUpperCase() + local.slice(1)
}

/**
 * Whether `sub` is the Google account this person signs in with. Their first sign-in records it.
 * The write keeps an account already recorded, so of two accounts signing in at once only the first is kept and the other is refused.
 */
async function isTheirAccount(db: Database, row: { id: string; googleSub: string | null }, sub: string): Promise<boolean> {
  if (row.googleSub) return row.googleSub === sub
  const [bound] = await db
    .update(person)
    .set({ googleSub: sql`coalesce(${person.googleSub}, ${sub})` })
    .where(eq(person.id, row.id))
    .returning({ googleSub: person.googleSub })
  return bound?.googleSub === sub
}

async function personFor(c: Context<AppEnv>, { email, sub }: { email: string; sub: string }): Promise<{ personId: string } | { error: SignInError }> {
  const db = database(c.env)
  const [businesses, people] = await db.batch([
    db.select({ id: business.id }).from(business),
    db.select().from(person).where(eq(person.email, email)),
  ])
  const existing = people[0]

  if (businesses.length === 0) {
    // Before setup the deployment belongs to nobody, and only the named owner may claim it.
    if (email !== c.env.OWNER_EMAIL.trim().toLowerCase()) return { error: 'not_owner' }
    if (existing) return (await isTheirAccount(db, existing, sub)) ? { personId: existing.id } : { error: 'other_account' }
    const id = crypto.randomUUID()
    await db.insert(person).values({ id, email, displayName: nameFromEmail(email), role: 'owner', state: 'active', googleSub: sub })
    return { personId: id }
  }

  const next = existing && nextPersonState(existing.state, 'sign_in')
  if (!existing || !next) return { error: 'not_invited' }
  if (!(await isTheirAccount(db, existing, sub))) return { error: 'other_account' }
  if (next !== existing.state) {
    await db.batch([
      db.update(person).set({ state: next, updatedAt: new Date().toISOString() }).where(eq(person.id, existing.id)),
      audit(db, { personId: existing.id }, { action: 'person.joined', entity: 'person', entityId: existing.id }),
    ])
  }
  return { personId: existing.id }
}

export const auth = router()
  .get('/google/start', allow({ public: true }), async (c) => {
    if (deviceToken(c)) return backToSignIn(c, 'shared_device')
    const { url, pending } = await beginSignIn(c.env, callbackUrl(c))
    const value = base64Url(
      new TextEncoder().encode(JSON.stringify({ ...pending, returnTo: safeReturnUrl(c, c.req.query('return')) })),
    )
    const pendingAt = pendingCookie(c)
    setCookie(c, pendingAt.name, value, { ...pendingAt.options, maxAge: PENDING_SECONDS })
    return c.redirect(url, 302)
  })
  .get('/google/callback', allow({ public: true }), async (c) => {
    const pendingAt = pendingCookie(c)
    const cookie = getCookie(c, pendingAt.name)
    deleteCookie(c, pendingAt.name, pendingAt.options)
    if (deviceToken(c)) return backToSignIn(c, 'shared_device')

    let pending: z.infer<typeof pendingSchema>
    try {
      pending = pendingSchema.parse(JSON.parse(fromBase64Url(cookie ?? '')))
    } catch {
      return backToSignIn(c, 'expired')
    }
    if (c.req.query('error')) return backToSignIn(c, 'cancelled')
    const code = c.req.query('code')
    if (!code || c.req.query('state') !== pending.state) return backToSignIn(c, 'expired')

    const result = await completeSignIn(c.env, { code, redirectUri: callbackUrl(c), pending })
    if (!result.ok) {
      console.error(JSON.stringify({ message: 'google sign-in failed', reason: result.reason }))
      return backToSignIn(c, 'google')
    }

    const found = await personFor(c, result)
    if ('error' in found) return backToSignIn(c, found.error)
    await createSession(c, found.personId)
    return c.redirect(safeReturnUrl(c, pending.returnTo), 302)
  })
  .post('/sign-out', allow({ public: true }), async (c) => {
    await endSession(c)
    return c.json({ ok: true })
  })
