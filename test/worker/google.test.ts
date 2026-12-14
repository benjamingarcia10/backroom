import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { beginSignIn, completeSignIn } from '../../src/worker/auth/google.ts'

function withBase(base: string): Env {
  return { ...env, GOOGLE_API_BASE: base } as Env
}

async function hostsFor(base: string): Promise<{ authorize: string; token: string }> {
  const { url, pending } = await beginSignIn(withBase(base), 'https://backroom.test/api/auth/google/callback')
  let token = ''
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    token = String(input instanceof Request ? input.url : input)
    return new Response(null, { status: 500 })
  })
  await completeSignIn(withBase(base), { code: 'code', redirectUri: 'https://backroom.test/cb', pending })
  return { authorize: new URL(url).origin, token: new URL(token).origin }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('GOOGLE_API_BASE', () => {
  it.each(['http://127.0.0.1:5199', 'http://localhost:5199/'])('sends sign-in to a fake Google on this machine: %s', async (base) => {
    const origin = new URL(base).origin
    expect(await hostsFor(base)).toEqual({ authorize: origin, token: origin })
  })

  it.each(['https://evil.example', 'http://127.0.0.1.evil.example', 'http://10.0.0.1:5199', 'not a url'])(
    'is ignored and logged when it names any other host: %s',
    async (base) => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      expect(await hostsFor(base)).toEqual({
        authorize: 'https://accounts.google.com',
        token: 'https://oauth2.googleapis.com',
      })
      expect(logged).toHaveBeenCalled()
    },
  )

  it('uses the real Google when empty, without logging', async () => {
    const logged = vi.spyOn(console, 'error')
    expect(await hostsFor('')).toEqual({ authorize: 'https://accounts.google.com', token: 'https://oauth2.googleapis.com' })
    expect(logged).not.toHaveBeenCalled()
  })
})
