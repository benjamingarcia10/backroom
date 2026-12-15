/** The code and message every API request gets from a Worker whose key did not make its database's fingerprint. */
export const DATABASE_CLAIMED = 'database_claimed'
export const DATABASE_CLAIMED_MESSAGE = 'This database already belongs to another Backroom copy. Nothing was changed.'
/** The code and message every API request gets from a Worker that has no SESSION_KEY secret. */
export const MISSING_KEY = 'not_configured'
export const MISSING_KEY_MESSAGE =
  'This copy of Backroom is missing its SESSION_KEY secret, so it serves nothing yet. Add SESSION_KEY in the Cloudflare dashboard, under the Worker’s Settings, Variables and Secrets, or run npm run setup.'

const encoder = new TextEncoder()

async function hmac(key: BufferSource, message: string): Promise<ArrayBuffer> {
  const imported = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return crypto.subtle.sign('HMAC', imported, encoder.encode(message))
}

/**
 * The fingerprint a deployment stores in its database, from its SESSION_KEY.
 * A key of its own is derived under a label first, so the fingerprint shares
 * nothing with the session, device and PIN hashes made from the same secret,
 * and the stored value says nothing about the key. Shared because the setup
 * script computes the same value when it binds a database to a new key.
 */
export async function deploymentFingerprint(sessionKey: string): Promise<string> {
  const derived = await hmac(encoder.encode(sessionKey), 'backroom deployment fingerprint key v1')
  const bytes = new Uint8Array(await hmac(derived, 'backroom deployment fingerprint v1'))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * The one statement that moves a database to another key: what
 * `npm run setup -- --new-session-key` sends through Wrangler, with the
 * fingerprint of the key it is about to install. The fingerprint is hex, so
 * it is safe inside the SQL text.
 */
/** Undoes a re-bind of a database nobody had claimed, when its new key could not be installed. */
export const RELEASE_STATEMENT = 'DELETE FROM deployment'

export function rebindStatement(fingerprint: string): string {
  if (!/^[0-9a-f]{64}$/.test(fingerprint)) throw new Error('A fingerprint is 64 hex digits')
  return `INSERT INTO deployment (id, fingerprint) VALUES (1, '${fingerprint}') ON CONFLICT (id) DO UPDATE SET fingerprint = excluded.fingerprint, claimed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
}
