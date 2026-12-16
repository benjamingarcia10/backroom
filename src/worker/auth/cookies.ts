import type { Context } from 'hono'
import { LOOPBACK_HOSTS } from './google.ts'

/**
 * The name and attributes of a cookie this app sets. The __Host- prefix makes a browser refuse
 * the cookie unless it is Secure, has Path=/ and names no Domain, so no other subdomain can set
 * or overwrite it. It applies over plain http too, so a custom domain without https sets no
 * credential a network can read. Only a loopback host, where local development and the tests
 * run over plain http, gets the plain name and no Secure.
 */
export function appCookie(c: Context, name: string, sameSite: 'Lax' | 'Strict') {
  const secure = !LOOPBACK_HOSTS.has(new URL(c.req.url).hostname)
  return { name: secure ? `__Host-${name}` : name, options: { path: '/', httpOnly: true, secure, sameSite } }
}
