/** The two secrets a copy makes for itself. Everything else it is told. */
export const KEY_SECRETS = ['SESSION_KEY', 'TOKEN_KEY'] as const
export type KeySecret = (typeof KEY_SECRETS)[number]

export const MIN_KEY_LENGTH = 32

/**
 * Every value either key has had in this repository's example file or its
 * local stand-ins. They are public, so a copy holding one is refused. All are
 * shorter than the minimum today; the list is what keeps a longer one out if
 * an example value is ever written again.
 */
export const PUBLIC_KEYS: readonly string[] = ['local-session-key-change-me', 'local-token-key-change-me', 'local-session-key', 'local-token-key']

export type KeyProblem = 'missing' | 'placeholder' | 'short'

export function keyProblem(value: string | undefined): KeyProblem | null {
  if (!value) return 'missing'
  if (PUBLIC_KEYS.includes(value)) return 'placeholder'
  return value.length < MIN_KEY_LENGTH ? 'short' : null
}

export interface ConfigurationProblem {
  secret: KeySecret
  problem: KeyProblem
}

/** The first of the two keys a Worker cannot safely run with, or null when both will do. */
export function configurationProblem(env: Partial<Record<KeySecret, string>>): ConfigurationProblem | null {
  for (const secret of KEY_SECRETS) {
    const problem = keyProblem(env[secret])
    if (problem) return { secret, problem }
  }
  return null
}

const SAID: Record<KeyProblem, string> = {
  missing: 'is missing',
  placeholder: 'is an example value that anyone can read in the public repository',
  short: `is shorter than ${MIN_KEY_LENGTH} characters`,
}

/** The code and message every API request gets from a Worker whose keys will not do. */
export const NOT_CONFIGURED = 'not_configured'

export function notConfiguredMessage({ secret, problem }: ConfigurationProblem): string {
  return `This copy of Backroom serves nothing yet: its ${secret} secret ${SAID[problem]}. Set ${secret} to a new random value of ${MIN_KEY_LENGTH} characters or more in the Cloudflare dashboard, under the Worker’s Settings, Variables and Secrets, or run npm run setup.`
}
