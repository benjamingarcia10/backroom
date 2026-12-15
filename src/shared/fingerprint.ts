/** The code and message every API request gets from a Worker whose key did not make its database's fingerprint. */
export const DATABASE_CLAIMED = 'database_claimed'
export const DATABASE_CLAIMED_MESSAGE = 'This copy’s secret key is not the one its database is bound to, so it opened nothing. Nothing was changed.'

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
export function rebindStatement(fingerprint: string): string {
  if (!/^[0-9a-f]{64}$/.test(fingerprint)) throw new Error('A fingerprint is 64 hex digits')
  return `INSERT INTO deployment (id, fingerprint) VALUES (1, '${fingerprint}') ON CONFLICT (id) DO UPDATE SET fingerprint = excluded.fingerprint, claimed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
}
