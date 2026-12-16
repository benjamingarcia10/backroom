import { z } from 'zod'
import { fromBase64Url, randomToken, sha256 } from './encoding.ts'

const GOOGLE_ACCOUNTS = 'https://accounts.google.com'
const GOOGLE_OAUTH = 'https://oauth2.googleapis.com'

export const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost'])

/**
 * The fake Google server for local development and tests, or '' for the real Google.
 * Sign-in trusts whatever this host answers, so only an address on this machine is
 * honoured. A deployed Worker cannot reach one, which keeps the override inert there.
 */
export function fakeGoogleBase(env: Env): string {
  const value: string = env.GOOGLE_API_BASE
  if (!value) return ''
  const url = URL.parse(value)
  if (url && LOOPBACK_HOSTS.has(url.hostname)) return value.replace(/\/+$/, '')
  console.error(JSON.stringify({ message: 'GOOGLE_API_BASE ignored: it must be a loopback address', value }))
  return ''
}

function endpoints(env: Env) {
  const fake = fakeGoogleBase(env)
  return {
    authorize: `${fake || GOOGLE_ACCOUNTS}/o/oauth2/v2/auth`,
    token: `${fake || GOOGLE_OAUTH}/token`,
  }
}

/** What the browser must bring back from Google for the sign-in to count. */
export interface PendingSignIn {
  state: string
  verifier: string
  nonce: string
}

export async function beginSignIn(env: Env, redirectUri: string): Promise<{ url: string; pending: PendingSignIn }> {
  const pending: PendingSignIn = { state: randomToken(), verifier: randomToken(), nonce: randomToken() }
  const url = new URL(endpoints(env).authorize)
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email',
    state: pending.state,
    nonce: pending.nonce,
    code_challenge: await sha256(pending.verifier),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString()
  return { url: url.toString(), pending }
}

const tokenResponse = z.object({ id_token: z.string() })

const idTokenClaims = z.object({
  iss: z.enum(['https://accounts.google.com', 'accounts.google.com']),
  aud: z.string(),
  exp: z.number(),
  nonce: z.string(),
  sub: z.string().min(1),
  email: z.string().min(3),
  email_verified: z.union([z.boolean(), z.enum(['true', 'false'])]),
})

/** `sub` is the Google account's own id. Unlike the email, Google never gives it to another account. */
export type SignInResult = { ok: true; email: string; sub: string } | { ok: false; reason: string }

/**
 * Exchanges the code for an ID token and reads the email and account id from it.
 *
 * The token's signature is not checked. It arrives straight from Google's
 * token endpoint over TLS, in answer to a request that carried the client
 * secret, and OpenID Connect accepts that channel as proof of who issued it.
 * The claims are still checked, because they tie the token to this app and
 * to this browser's sign-in attempt.
 */
export async function completeSignIn(
  env: Env,
  input: { code: string; redirectUri: string; pending: PendingSignIn },
): Promise<SignInResult> {
  const response = await fetch(endpoints(env).token, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: input.code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: input.redirectUri,
      code_verifier: input.pending.verifier,
    }),
  })
  if (!response.ok) return { ok: false, reason: `token endpoint answered ${response.status}` }

  const tokens = tokenResponse.safeParse(await response.json().catch(() => null))
  if (!tokens.success) return { ok: false, reason: 'token response had no id_token' }
  return emailFromIdToken(env, tokens.data.id_token, input.pending.nonce)
}

/** The verified email and account id in an ID token that arrived straight from Google's token endpoint. See `completeSignIn` for why the signature is not checked. */
export function emailFromIdToken(env: Env, idToken: string, nonce: string): SignInResult {
  let payload: unknown
  try {
    payload = JSON.parse(fromBase64Url(idToken.split('.')[1] ?? ''))
  } catch {
    return { ok: false, reason: 'id_token is not a JWT' }
  }
  const claims = idTokenClaims.safeParse(payload)
  if (!claims.success) return { ok: false, reason: 'id_token is missing a claim' }
  if (claims.data.aud !== env.GOOGLE_CLIENT_ID) return { ok: false, reason: 'id_token is for another client' }
  if (claims.data.nonce !== nonce) return { ok: false, reason: 'id_token nonce does not match' }
  if (claims.data.exp * 1000 < Date.now()) return { ok: false, reason: 'id_token has expired' }
  if (String(claims.data.email_verified) !== 'true') return { ok: false, reason: 'email is not verified' }

  return { ok: true, email: claims.data.email.toLowerCase(), sub: claims.data.sub }
}
