import { base64Url } from '../auth/encoding.ts'

/**
 * Seals the Google tokens before they reach D1. The key is derived from
 * TOKEN_KEY with HKDF under a label of its own, so no other use of that
 * secret can produce or read these values. Each seal draws a fresh nonce, and
 * the purpose is bound in as associated data, so a sealed access token cannot
 * be passed off as a refresh token.
 */
const LABEL = 'backroom calendar token v1'
const NONCE_BYTES = 12

export type TokenPurpose = 'refresh' | 'access'

const keys = new Map<string, Promise<CryptoKey>>()

function keyFor(secret: string): Promise<CryptoKey> {
  let key = keys.get(secret)
  if (!key) {
    key = crypto.subtle
      .importKey('raw', new TextEncoder().encode(secret), 'HKDF', false, ['deriveKey'])
      .then((material) =>
        crypto.subtle.deriveKey(
          { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: new TextEncoder().encode(LABEL) },
          material,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt'],
        ),
      )
    keys.set(secret, key)
  }
  return key
}

function fromBase64Url(value: string): Uint8Array {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0))
}

export async function seal(secret: string, purpose: TokenPurpose, plaintext: string): Promise<string> {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES))
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: new TextEncoder().encode(purpose) },
    await keyFor(secret),
    new TextEncoder().encode(plaintext),
  )
  const joined = new Uint8Array(NONCE_BYTES + sealed.byteLength)
  joined.set(nonce)
  joined.set(new Uint8Array(sealed), NONCE_BYTES)
  return base64Url(joined)
}

/** The token, or null when the value was sealed under another key or for another purpose, or was altered. */
export async function unseal(secret: string, purpose: TokenPurpose, sealed: string): Promise<string | null> {
  try {
    const bytes = fromBase64Url(sealed)
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(0, NONCE_BYTES), additionalData: new TextEncoder().encode(purpose) },
      await keyFor(secret),
      bytes.slice(NONCE_BYTES),
    )
    return new TextDecoder().decode(plain)
  } catch {
    return null
  }
}
