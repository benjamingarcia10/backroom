import type { Context } from 'hono'

/**
 * The name and attributes of a cookie this app sets. Over https the name takes the __Host- prefix,
 * which makes a browser refuse the cookie unless it is Secure, has Path=/ and names no Domain,
 * so no other subdomain can set or overwrite it.
 */
export function appCookie(c: Context, name: string, sameSite: 'Lax' | 'Strict') {
  const secure = new URL(c.req.url).protocol === 'https:'
  return { name: secure ? `__Host-${name}` : name, options: { path: '/', httpOnly: true, secure, sameSite } }
}
