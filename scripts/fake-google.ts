/**
 * A local stand-in for Google. Sign-in and Calendar sync talk to this server
 * in development and in tests, so nothing needs a real Google account.
 *
 *   npm run fake-google -- --port 5199
 *
 * This file only puts `scripts/fake-google-app.ts` behind a node server. The
 * endpoints, the state and the test controls live there, so a Worker test can
 * run the same fake in-process.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createFakeGoogleApp } from './fake-google-app.ts'
import { FAKE_GOOGLE_PORT } from './lib/ports.ts'
import { flag } from './lib/run.ts'

export { STRANGER_EMAIL, type RecordedRequest, type State } from './fake-google-app.ts'

async function toRequest(request: IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  const headers = new Headers()
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === 'string') headers.set(name, value)
  }
  const method = request.method ?? 'GET'
  return new Request(new URL(request.url ?? '/', 'http://127.0.0.1'), {
    method,
    headers,
    body: method === 'GET' || method === 'HEAD' ? undefined : Buffer.concat(chunks),
  })
}

export function createFakeGoogle() {
  const app = createFakeGoogleApp()

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const reply = await app.fetch(await toRequest(request))
    response.writeHead(reply.status, Object.fromEntries(reply.headers))
    response.end(Buffer.from(await reply.arrayBuffer()))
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
