import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_MODULES } from '../../src/shared/modules.ts'
import { addPerson, auditActions, call, errorCode, migrate, ORIGIN, signIn, SESSION_COOKIE } from './support.ts'

const OWNER = 'owner@example.com'

const setupBody = {
  ownerName: 'Rowan Vale',
  business: { name: 'Test Shop', timeZone: 'America/Chicago', weekStart: 1, payPeriod: 'monthly', payPeriodAnchor: null },
  locations: [{ name: 'Main Street', address: '', pastMidnight: false, hours: [{ weekday: 1, opens: 540, closes: 1020 }] }],
  shiftTemplates: [
    { name: 'Morning', locationId: null, starts: 540, ends: 780 },
    { name: 'Brunch', locationId: null, starts: 600, ends: 900, weekdays: [6, 0] },
  ],
  modules: DEFAULT_MODULES,
  checklists: ['Opening', 'Closing'],
}

async function count(table: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT count(*) AS total FROM ${table}`).first<{ total: number }>()
  return row?.total ?? 0
}

beforeAll(migrate)

describe('before setup', () => {
  it('refuses an account that is not OWNER_EMAIL and writes nothing', async () => {
    const attempt = await signIn('stranger@example.com')
    expect(attempt.response.status).toBe(302)
    expect(attempt.response.headers.get('location')).toBe('/sign-in?error=not_owner')
    expect(attempt.cookie).toBeNull()
    expect(await count('person')).toBe(0)
    expect(await count('session')).toBe(0)
  })

  it('tells a signed-out visitor nothing but that setup has not run', async () => {
    expect(await (await call('/api/bootstrap')).json()).toEqual({ setup: false, businessName: null, viewer: null, business: null, device: null, version: expect.any(String) })
  })

  it('signs the owner in, with a cookie a script cannot read and another site cannot send', async () => {
    const attempt = await signIn(OWNER)
    expect(attempt.response.headers.get('location')).toBe(`${ORIGIN}/`)
    expect(attempt.tokenUrl).toBe('https://oauth2.googleapis.com/token')
    const header = attempt.response.headers.getSetCookie().find((value) => value.startsWith(SESSION_COOKIE))
    expect(header).toMatch(/HttpOnly/i)
    expect(header).toMatch(/Secure/i)
    expect(header).toMatch(/SameSite=Lax/i)
    expect(header).toMatch(/Path=\//i)

    const bootstrap = await (await call('/api/bootstrap', { cookie: attempt.cookie ?? '' })).json()
    expect(bootstrap).toMatchObject({ setup: false, viewer: { email: OWNER, role: 'owner' }, business: null })
  })

  it('refuses another Google account that holds the owner’s address', async () => {
    const attempt = await signIn(OWNER, { claims: { sub: 'not-the-owner' } })
    expect(attempt.response.headers.get('location')).toBe('/sign-in?error=other_account')
    expect(attempt.cookie).toBeNull()
  })

  it('keeps every other route shut until the wizard has run', async () => {
    const { cookie } = await signIn(OWNER)
    for (const path of ['/api/people', '/api/settings', '/api/workplace']) {
      const response = await call(path, { cookie: cookie ?? '' })
      expect(response.status, path).toBe(409)
      expect(await errorCode(response), path).toBe('setup_required')
    }
  })

  it('rejects a wizard answer with a message for each wrong field', async () => {
    const { cookie } = await signIn(OWNER)
    const response = await call('/api/setup', {
      method: 'POST',
      cookie: cookie ?? '',
      body: {
        ...setupBody,
        business: { ...setupBody.business, name: '  ', timeZone: 'Mars/Olympus', payPeriod: 'biweekly' },
        locations: [{ name: '', hours: [{ weekday: 1, opens: 1020, closes: 540 }] }],
      },
    })
    expect(response.status).toBe(400)
    const body: { error: { fields: Record<string, string> } } = await response.json()
    expect(Object.keys(body.error.fields).toSorted()).toEqual([
      'business.name',
      'business.payPeriodAnchor',
      'business.timeZone',
      'locations.0.hours.0.closes',
      'locations.0.name',
    ])
    expect(await count('business')).toBe(0)
  })

  it('lets the owner finish setup once', async () => {
    const { cookie } = await signIn(OWNER)
    const first = await call('/api/setup', { method: 'POST', cookie: cookie ?? '', body: setupBody })
    expect(first.status).toBe(201)

    const bootstrap = await (await call('/api/bootstrap', { cookie: cookie ?? '' })).json()
    expect(bootstrap).toMatchObject({
      setup: true,
      businessName: 'Test Shop',
      viewer: { displayName: 'Rowan Vale', role: 'owner' },
      business: { timeZone: 'America/Chicago', payPeriod: 'monthly', payPeriodAnchor: null, modules: DEFAULT_MODULES },
    })
    const workplace = await (await call('/api/workplace', { cookie: cookie ?? '' })).json()
    expect(workplace).toMatchObject({
      locations: [{ name: 'Main Street', address: null, hours: [{ weekday: 1, opens: 540, closes: 1020 }] }],
      shiftTemplates: [
        { name: 'Morning', starts: 540, ends: 780, weekdays: [0, 1, 2, 3, 4, 5, 6] },
        { name: 'Brunch', starts: 600, ends: 900, weekdays: [0, 6] },
      ],
    })
    expect(await auditActions()).toContain('business.set_up')
    const checklists = await env.DB.prepare('SELECT name, weekdays FROM checklist_template ORDER BY position').all()
    expect(checklists.results, 'each location starts with the checklists the wizard named').toEqual([
      { name: 'Opening', weekdays: 127 },
      { name: 'Closing', weekdays: 127 },
    ])

    const second = await call('/api/setup', { method: 'POST', cookie: cookie ?? '', body: setupBody })
    expect(second.status).toBe(409)
    expect(await errorCode(second)).toBe('already_set_up')
    expect(await count('location')).toBe(1)
  })
})

describe('after setup', () => {
  it('shows a signed-out visitor the business name and nothing else', async () => {
    expect(await (await call('/api/bootstrap')).json()).toEqual({
      setup: true,
      businessName: 'Test Shop',
      viewer: null,
      business: null,
      device: null,
      version: expect.any(String),
    })
    for (const path of ['/api/people', '/api/settings', '/api/workplace']) {
      const response = await call(path)
      expect(response.status, path).toBe(401)
      expect(await response.json(), path).toEqual({ error: { code: 'signed_out', message: 'Sign in to continue.' } })
    }
  })

  it('refuses an email nobody invited, sets no cookie and writes no row', async () => {
    const people = await count('person')
    const attempt = await signIn('stranger@example.com')
    expect(attempt.response.headers.get('location')).toBe('/sign-in?error=not_invited')
    expect(attempt.response.headers.getSetCookie().some((value) => value.startsWith(SESSION_COOKIE))).toBe(false)
    expect(await count('person')).toBe(people)
  })

  it('no longer treats OWNER_EMAIL as special once people exist', async () => {
    await env.DB.prepare("UPDATE person SET state = 'removed' WHERE email = ?").bind(OWNER).run()
    expect((await signIn(OWNER)).response.headers.get('location')).toBe('/sign-in?error=not_invited')
    await env.DB.prepare("UPDATE person SET state = 'active' WHERE email = ?").bind(OWNER).run()
  })

  it('makes an invited person active on their first sign-in, whatever case Google reports', async () => {
    const id = await addPerson('newhire@example.com', 'staff', 'invited')
    const attempt = await signIn('NewHire@Example.com')
    expect(attempt.cookie).not.toBeNull()
    const row = await env.DB.prepare('SELECT state FROM person WHERE id = ?').bind(id).first<{ state: string }>()
    expect(row?.state).toBe('active')
    expect(await auditActions()).toContain('person.joined')
  })

  it('refuses a removed person', async () => {
    await addPerson('gone@example.com', 'staff', 'removed')
    expect((await signIn('gone@example.com')).response.headers.get('location')).toBe('/sign-in?error=not_invited')
  })

  it('ends a session at its expiry time', async () => {
    const { cookie } = await signIn(OWNER)
    expect((await call('/api/people', { cookie: cookie ?? '' })).status).toBe(200)

    await env.DB.prepare("UPDATE session SET expires_at = '2020-01-01T00:00:00.000Z'").run()
    const expired = await call('/api/people', { cookie: cookie ?? '' })
    expect(expired.status).toBe(401)
    expect((await (await call('/api/bootstrap', { cookie: cookie ?? '' })).json()) as object).toMatchObject({ viewer: null })
  })

  it('gives a session in its second half a fresh thirty days', async () => {
    const { cookie } = await signIn(OWNER)
    const soon = new Date(Date.now() + 3 * 86_400_000).toISOString()
    await env.DB.prepare('UPDATE session SET expires_at = ? WHERE expires_at > ?').bind(soon, new Date().toISOString()).run()

    const response = await call('/api/people', { cookie: cookie ?? '' })
    expect(response.status).toBe(200)
    expect(response.headers.getSetCookie().some((value) => value.startsWith(SESSION_COOKIE))).toBe(true)
    const row = await env.DB.prepare('SELECT max(expires_at) AS latest FROM session').first<{ latest: string }>()
    expect(new Date(row?.latest ?? 0).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000)
  })

  it('ends a session ninety days after sign-in, however often it is used', async () => {
    const day = 86_400_000
    const at = (days: number) => new Date(Date.now() + days * day).toISOString()
    await env.DB.prepare('DELETE FROM session').run()
    const cookie = (await signIn(OWNER)).cookie ?? ''

    const signedIn = at(-80)
    await env.DB.prepare('UPDATE session SET created_at = ?, expires_at = ?').bind(signedIn, at(3)).run()
    expect((await call('/api/people', { cookie })).status).toBe(200)
    const row = await env.DB.prepare('SELECT expires_at FROM session').first<{ expires_at: string }>()
    expect(new Date(row?.expires_at ?? 0).getTime()).toBe(new Date(signedIn).getTime() + 90 * day)
    expect((await call('/api/people', { cookie })).headers.getSetCookie().some((value) => value.startsWith(SESSION_COOKIE))).toBe(false)

    await env.DB.prepare('UPDATE session SET created_at = ?, expires_at = ?').bind(at(-91), at(3)).run()
    await call('/api/people', { cookie })
    expect((await call('/api/people', { cookie })).status).toBe(401)
  })

  it('signs out by deleting the session, so the old cookie stops working', async () => {
    const { cookie } = await signIn(OWNER)
    const out = await call('/api/auth/sign-out', { method: 'POST', cookie: cookie ?? '' })
    expect(out.status).toBe(200)
    expect((await call('/api/people', { cookie: cookie ?? '' })).status).toBe(401)
  })
})

describe('the Google account a person signs in with', () => {
  const BOUND = 'bound@example.com'
  const location = async (sub: string) => (await signIn(BOUND, { claims: { sub } })).response.headers.get('location')

  it('is the first one to sign in, and another account that later holds the address is refused', async () => {
    await addPerson(BOUND, 'staff', 'invited')
    expect(await location('first-account')).toBe(`${ORIGIN}/`)
    const other = await signIn(BOUND, { claims: { sub: 'second-account' } })
    expect(other.response.headers.get('location')).toBe('/sign-in?error=other_account')
    expect(other.cookie).toBeNull()
    expect(await location('first-account')).toBe(`${ORIGIN}/`)
  })

  it('changes only when a manager removes the address and invites it again', async () => {
    const owner = (await signIn(OWNER)).cookie ?? ''
    expect((await call(`/api/people/per-${BOUND}`, { method: 'DELETE', cookie: owner })).status).toBe(200)
    const invited = await call('/api/people', { method: 'POST', cookie: owner, body: { email: BOUND, displayName: 'Bound', role: 'staff' } })
    expect(invited.status).toBe(201)

    expect(await location('second-account')).toBe(`${ORIGIN}/`)
    expect(await location('first-account')).toBe('/sign-in?error=other_account')
  })
})

describe('a sign-in that does not add up', () => {
  it.each([
    ['a state that is not the one this browser started with', { tamperState: true }, 'expired'],
    ['a token minted for another sign-in attempt', { claims: { nonce: 'someone-elses' } }, 'google'],
    ['a token minted for another app', { claims: { aud: 'another-client' } }, 'google'],
    ['a token from another issuer', { claims: { iss: 'https://accounts.example.com' } }, 'google'],
    ['a token that has expired', { claims: { exp: 1 } }, 'google'],
    ['an email Google has not verified', { claims: { email_verified: false } }, 'google'],
  ] as const)('is refused: %s', async (_name, options, error) => {
    const attempt = await signIn(OWNER, options)
    expect(attempt.response.headers.get('location')).toBe(`/sign-in?error=${error}`)
    expect(attempt.cookie).toBeNull()
  })

  it('is refused when the browser brings no pending sign-in at all', async () => {
    const response = await call('/api/auth/google/callback?code=x&state=y')
    expect(response.headers.get('location')).toBe('/sign-in?error=expired')
  })

  it('returns to the page that was asked for', async () => {
    expect((await signIn(OWNER, { returnTo: '/schedule?week=2026-12-14#today' })).response.headers.get('location')).toBe(
      `${ORIGIN}/schedule?week=2026-12-14#today`,
    )
  })

  it('sends a link that names another site to the home page', async () => {
    const elsewhere = ['//evil.example', 'https://evil.example', '/\\evil.example', '/\t/evil.example', '/\n/evil.example']
    for (const value of [...elsewhere, ' //evil.example']) {
      expect((await signIn(OWNER, { returnTo: value })).response.headers.get('location'), value).toBe(`${ORIGIN}/`)
    }
  })

  // Each value is read the way the browser reads a Location header: resolved against this site.
  const tricky = [
    '/.//evil.example',
    '/..//evil.example',
    '/a/..//evil.example',
    '/%2e//evil.example',
    '/%2E%2E//evil.example',
    '/./\\evil.example',
    '/.\\/evil.example',
    '\\\\evil.example',
    '/\\/evil.example',
    '\t//evil.example',
    '/\t/evil.example',
    '//\tevil.example',
    '/\r\n/evil.example',
    '/./\n/evil.example',
    '//evil.example/%2e%2e',
    '///evil.example',
    '//user:pass@evil.example',
    '/@evil.example',
    'https://user@backroom.test@evil.example',
    'HTTPS://evil.example',
    'hTTp://evil.example',
    'https:evil.example',
    'https:/\\evil.example',
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html,hi',
    './/evil.example',
    '..//evil.example',
    '',
  ]

  it.each(tricky)('never leaves this site, whatever the link says: %j', async (value) => {
    const location = (await signIn(OWNER, { query: `?return=${encodeURIComponent(value)}` })).response.headers.get('location')
    expect(new URL(location ?? '', ORIGIN).origin).toBe(ORIGIN)
  })

  it.each(['?return=/%09/evil.example', '?return=/%0A/evil.example', '?return=/%0D%0A/evil.example', '?return=/.//evil.example'])(
    'never leaves this site when the raw link is %s',
    async (query) => {
      const location = (await signIn(OWNER, { query })).response.headers.get('location')
      expect(new URL(location ?? '', ORIGIN).origin).toBe(ORIGIN)
    },
  )

  it.each(['//evil.example', '/.//evil.example', 'https://evil.example'])(
    'never leaves this site when the pending cookie itself says %s',
    async (returnTo) => {
      const location = (await signIn(OWNER, { pendingReturnTo: returnTo })).response.headers.get('location')
      expect(new URL(location ?? '', ORIGIN).origin).toBe(ORIGIN)
    },
  )
})

describe('the pending sign-in cookie', () => {
  const setCookies = (response: Response, name: string) => response.headers.getSetCookie().filter((value) => value.startsWith(`${name}=`))

  it('is bound to this host, so no other subdomain can set one', async () => {
    const [header] = setCookies(await call('/api/auth/google/start'), '__Host-backroom_signin')
    expect(header).toMatch(/; Path=\/(;|$)/i)
    expect(header).toMatch(/; Secure(;|$)/i)
    expect(header).not.toMatch(/Domain=/i)
  })

  it('is read and cleared under the name it was set with', async () => {
    const attempt = await signIn(OWNER)
    expect(attempt.cookie).not.toBeNull()
    const [cleared] = setCookies(attempt.response, '__Host-backroom_signin')
    expect(cleared).toMatch(/^__Host-backroom_signin=;/)
    expect(cleared).toMatch(/Max-Age=0/i)
    expect(cleared).toMatch(/; Path=\/(;|$)/i)
  })

  it('is ignored without the prefix, as one planted by another subdomain arrives', async () => {
    const attempt = await signIn(OWNER, { pendingName: 'backroom_signin' })
    expect(attempt.response.headers.get('location')).toBe('/sign-in?error=expired')
    expect(attempt.cookie).toBeNull()
  })
})

describe('the cookies on each kind of host', () => {
  const header = (response: Response, name: string) => response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`))

  it('are Secure and bound to the host on a custom domain served over plain http', async () => {
    const base = 'http://shop.example'
    expect(header(await call('/api/auth/google/start', { base }), '__Host-backroom_signin')).toMatch(/; Secure(;|$)/i)
    expect(header((await signIn(OWNER, { base })).response, '__Host-backroom_session')).toMatch(/; Secure(;|$)/i)
  })

  it.each(['http://127.0.0.1:4317', 'http://localhost:5173'])('keep the plain name, without Secure, on %s where local development runs', async (base) => {
    expect(header(await call('/api/auth/google/start', { base }), 'backroom_signin')).not.toMatch(/Secure/i)
    const attempt = await signIn(OWNER, { base })
    expect(header(attempt.response, 'backroom_session')).not.toMatch(/Secure/i)
    expect((await call('/api/people', { base, cookie: attempt.cookie ?? '' })).status).toBe(200)
  })
})

describe('requests from another site', () => {
  it('cannot change anything, even with a valid session cookie', async () => {
    const { cookie } = await signIn(OWNER)
    const body = { displayName: 'Injected', email: 'injected@example.com', role: 'owner' }

    for (const origin of [null, 'https://evil.example', 'http://backroom.test']) {
      const response = await call('/api/people', { method: 'POST', cookie: cookie ?? '', body, origin })
      expect(response.status, String(origin)).toBe(403)
      expect(await errorCode(response), String(origin)).toBe('cross_site')
    }
    const people: { people: Array<{ email: string }> } = await (await call('/api/people', { cookie: cookie ?? '' })).json()
    expect(people.people.map((row) => row.email)).not.toContain('injected@example.com')
  })
})
