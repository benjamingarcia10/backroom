/** Signs in over plain HTTP against a local app and the fake Google server, for scripts that have no browser. */

export function cookieOf(response: Response, name: string): string {
  const header = response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`))
  if (!header) throw new Error(`The response set no ${name} cookie (status ${response.status})`)
  return header.split(';')[0] ?? ''
}

export interface PreparedSignIn {
  /** The app's callback address, with the code the fake issued for the chosen account. */
  callbackUrl: string
  /** The cookie the app set when the sign-in started. The callback needs it. */
  pendingCookie: string
}

/** Everything up to the callback: starts the sign-in and picks `email` at the fake Google. */
export async function prepareSignIn(app: string, googleBase: string, email: string): Promise<PreparedSignIn> {
  const start = await fetch(`${app}/api/auth/google/start`, { redirect: 'manual' })
  const accounts = await (await fetch(start.headers.get('location') ?? '')).text()
  const requestId = /name="request" value="([^"]+)"/.exec(accounts)?.[1]
  if (!requestId) throw new Error('The fake Google account page did not load')
  const approved = await fetch(`${googleBase}/_approve?request=${requestId}&email=${encodeURIComponent(email)}`, {
    redirect: 'manual',
  })
  return { callbackUrl: approved.headers.get('location') ?? '', pendingCookie: cookieOf(start, 'backroom_signin') }
}

export function finishSignIn(prepared: PreparedSignIn): Promise<Response> {
  return fetch(prepared.callbackUrl, { headers: { cookie: prepared.pendingCookie }, redirect: 'manual' })
}

export const SESSION_COOKIE = 'backroom_session'

/** The session cookie for `email`, as `name=value`. */
export async function signIn(app: string, googleBase: string, email: string): Promise<string> {
  return cookieOf(await finishSignIn(await prepareSignIn(app, googleBase, email)), SESSION_COOKIE)
}
