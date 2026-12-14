/**
 * A local stand-in for Google. Sign-in and Calendar sync talk to this server
 * in development and in tests, so nothing needs a real Google account.
 *
 *   npm run fake-google -- --port 5199
 *
 * How it is laid out:
 *   - `State` is everything the fake remembers. Tests read it at GET /_state
 *     and clear it with POST /_reset.
 *   - `routes` is the list of endpoints. A feature that needs another Google
 *     endpoint adds its state to `State` and one entry to `routes`.
 *   - Every request to a Google-shaped endpoint is recorded in
 *     `state.requests`, so a test can assert on what the app sent.
 *
 * Sign-in: the authorize page lists the people of the demo fixture and takes
 * any other email, so a test or a developer picks who signs in. No password
 * exists. The token endpoint checks the client, the redirect address and the
 * PKCE verifier the way Google does, then answers with an ID token for the
 * chosen email.
 */
import { createHash, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { demo } from './fixtures/demo.ts'
import { FAKE_GOOGLE_PORT } from './lib/ports.ts'
import { flag } from './lib/run.ts'

/** An account that exists at Google and was never invited to the business. */
export const STRANGER_EMAIL = 'stranger@example.com'

export interface RecordedRequest {
  method: string
  path: string
  at: string
}

/** A sign-in that has reached the authorize page or been approved there. */
interface Authorization {
  clientId: string
  redirectUri: string
  state: string
  nonce: string
  codeChallenge: string
  /** Set once an account is chosen. */
  email?: string
}

export interface State {
  requests: RecordedRequest[]
  /** The emails offered on the authorize page. */
  accounts: string[]
  /** Keyed by the request id while the page is open, then by the code handed to the app. */
  authorizations: Record<string, Authorization>
  /** Every email that completed a sign-in, in order. */
  signIns: string[]
}

function emptyState(): State {
  return {
    requests: [],
    accounts: [...demo.people.map((person) => person.email), STRANGER_EMAIL],
    authorizations: {},
    signIns: [],
  }
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function base64Url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url')
}

function authorizePage(requestId: string, accounts: string[]): string {
  const choose = (email: string) => `
      <form method="get" action="/_approve">
        <input type="hidden" name="request" value="${escapeHtml(requestId)}">
        <button name="email" value="${escapeHtml(email)}">${escapeHtml(email)}</button>
      </form>`
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Fake Google sign-in</title>
    <style>
      body { font: 16px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color-scheme: light dark; }
      h1 { font-size: 1.25rem; }
      form { margin: 0 0 0.5rem; display: flex; gap: 0.5rem; }
      button, input { font: inherit; padding: 0.6rem 0.8rem; border-radius: 8px; border: 1px solid #8888; }
      button { cursor: pointer; flex: 1; text-align: start; }
      input[type=email] { flex: 1; min-width: 0; }
      .other button { flex: 0 0 auto; }
      p { color: #777; }
    </style>
  </head>
  <body>
    <h1>Fake Google sign-in</h1>
    <p>This stands in for Google on this computer. Choose who signs in.</p>
    ${accounts.map(choose).join('')}
    <form class="other" method="get" action="/_approve">
      <input type="hidden" name="request" value="${escapeHtml(requestId)}">
      <input type="email" name="email" aria-label="Another email" placeholder="another@example.com" required>
      <button>Use this email</button>
    </form>
    <form method="get" action="/_approve">
      <input type="hidden" name="request" value="${escapeHtml(requestId)}">
      <button name="cancel" value="1">Cancel</button>
    </form>
  </body>
</html>`
}

function redirect(location: string): Reply {
  return { status: 302, headers: { location }, body: '' }
}

function oauthError(error: string, description: string): Reply {
  return { status: 400, json: { error, error_description: description } }
}

interface Context {
  state: State
  url: URL
  request: IncomingMessage
  body: string
}

interface Reply {
  status?: number
  headers?: Record<string, string>
  json?: unknown
  body?: string
}

interface Route {
  method: string
  path: string | RegExp
  /** Control endpoints start with an underscore and are left out of `state.requests`. */
  handle(context: Context, match: RegExpMatchArray | null): Reply | Promise<Reply>
}

export function createFakeGoogle() {
  let state = emptyState()

  const routes: Route[] = [
    { method: 'GET', path: '/_state', handle: () => ({ json: state }) },
    {
      method: 'POST',
      path: '/_reset',
      handle: () => {
        state = emptyState()
        return { json: { ok: true } }
      },
    },
    {
      method: 'GET',
      path: '/o/oauth2/v2/auth',
      handle: ({ url }) => {
        const param = (name: string) => url.searchParams.get(name) ?? ''
        const missing = ['client_id', 'redirect_uri', 'state', 'nonce', 'code_challenge'].filter((name) => !param(name))
        if (missing.length > 0 || param('response_type') !== 'code' || param('code_challenge_method') !== 'S256') {
          return { status: 400, body: `The sign-in request is missing or has a wrong ${missing.join(', ') || 'response_type or code_challenge_method'}.` }
        }
        if (!param('scope').split(' ').includes('openid') || !param('scope').split(' ').includes('email')) {
          return { status: 400, body: 'The sign-in request must ask for the openid and email scopes.' }
        }
        const requestId = randomUUID()
        state.authorizations[requestId] = {
          clientId: param('client_id'),
          redirectUri: param('redirect_uri'),
          state: param('state'),
          nonce: param('nonce'),
          codeChallenge: param('code_challenge'),
        }
        return { body: authorizePage(requestId, state.accounts) }
      },
    },
    {
      method: 'GET',
      path: '/_approve',
      handle: ({ url }) => {
        const requestId = url.searchParams.get('request') ?? ''
        const authorization = state.authorizations[requestId]
        if (!authorization) return { status: 400, body: 'This sign-in page has expired. Start again from the app.' }
        delete state.authorizations[requestId]
        const back = new URL(authorization.redirectUri)
        back.searchParams.set('state', authorization.state)
        const email = url.searchParams.get('email')
        if (url.searchParams.has('cancel') || !email) {
          back.searchParams.set('error', 'access_denied')
          return redirect(back.toString())
        }
        const code = randomUUID()
        state.authorizations[code] = { ...authorization, email: email.trim().toLowerCase() }
        back.searchParams.set('code', code)
        return redirect(back.toString())
      },
    },
    {
      method: 'POST',
      path: '/token',
      handle: ({ body }) => {
        const form = new URLSearchParams(body)
        const code = form.get('code') ?? ''
        const authorization = state.authorizations[code]
        // A code works once, as at Google.
        delete state.authorizations[code]
        if (form.get('grant_type') !== 'authorization_code') return oauthError('unsupported_grant_type', 'Only authorization_code is supported.')
        if (!authorization?.email) return oauthError('invalid_grant', 'The code is unknown or was already used.')
        if (form.get('client_id') !== authorization.clientId || !form.get('client_secret')) {
          return oauthError('invalid_client', 'The client id or secret is wrong.')
        }
        if (form.get('redirect_uri') !== authorization.redirectUri) {
          return oauthError('invalid_grant', 'The redirect address does not match the one the sign-in started with.')
        }
        const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url')
        if (challenge !== authorization.codeChallenge) return oauthError('invalid_grant', 'The PKCE verifier does not match.')

        const now = Math.floor(Date.now() / 1000)
        const claims = {
          iss: 'https://accounts.google.com',
          aud: authorization.clientId,
          sub: createHash('sha256').update(authorization.email).digest('hex').slice(0, 21),
          email: authorization.email,
          email_verified: true,
          nonce: authorization.nonce,
          iat: now,
          exp: now + 3600,
        }
        state.signIns.push(authorization.email)
        return {
          json: {
            access_token: `fake-access-${randomUUID()}`,
            expires_in: 3600,
            scope: 'openid https://www.googleapis.com/auth/userinfo.email',
            token_type: 'Bearer',
            id_token: [base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })), base64Url(JSON.stringify(claims)), base64Url('fake-signature')].join('.'),
          },
        }
      },
    },
  ]

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const method = request.method ?? 'GET'

    let match: RegExpMatchArray | null = null
    const route = routes.find((candidate) => {
      if (candidate.method !== method) return false
      if (typeof candidate.path === 'string') return candidate.path === url.pathname
      match = url.pathname.match(candidate.path)
      return match !== null
    })

    if (!url.pathname.startsWith('/_')) {
      state.requests.push({ method, path: url.pathname + url.search, at: new Date().toISOString() })
    }

    let reply: Reply
    if (!route) {
      reply = { status: 404, json: { error: { code: 404, message: `The fake has no ${method} ${url.pathname}` } } }
    } else {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      reply = await route.handle({ state, url, request, body: Buffer.concat(chunks).toString() }, match)
    }

    const payload = reply.json === undefined ? (reply.body ?? '') : JSON.stringify(reply.json)
    response.writeHead(reply.status ?? 200, {
      'content-type': reply.json === undefined ? 'text/html; charset=utf-8' : 'application/json',
      'cache-control': 'no-store',
      ...reply.headers,
    })
    response.end(payload)
  }

  return createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { code: 500, message: String(error) } }))
    })
  })
}

if (import.meta.main) {
  const port = Number(flag('port') ?? process.env.FAKE_GOOGLE_PORT ?? FAKE_GOOGLE_PORT)
  createFakeGoogle().listen(port, '127.0.0.1', () => {
    console.log(`Fake Google is listening on http://127.0.0.1:${port}`)
  })
}
