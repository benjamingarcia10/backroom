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
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { flag } from './lib/run.ts'

export interface RecordedRequest {
  method: string
  path: string
  at: string
}

export interface State {
  requests: RecordedRequest[]
}

function emptyState(): State {
  return { requests: [] }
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
  const port = Number(flag('port') ?? process.env.FAKE_GOOGLE_PORT ?? 5199)
  createFakeGoogle().listen(port, '127.0.0.1', () => {
    console.log(`Fake Google is listening on http://127.0.0.1:${port}`)
  })
}
