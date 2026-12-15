/**
 * Matching a name in an imported file to someone in the app, and a location
 * name to a location. The order is fixed: the owner's own choice, the name as
 * written, the name ignoring case and spaces, then the email. Two candidates
 * at one step are ambiguous and wait for the owner. Nobody is ever created.
 */
import type { ImportValueMatch } from '../../shared/api.ts'
import { looseKey } from '../../shared/importFormat.ts'

export interface Candidate {
  id: string
  name: string
  email?: string
}

function only(found: readonly Candidate[]): Candidate | 'ambiguous' | null {
  if (found.length === 0) return null
  return found.length === 1 && found[0] ? found[0] : 'ambiguous'
}

export function matchValue(value: string, candidates: readonly Candidate[], choices: Readonly<Record<string, string | null>>): ImportValueMatch {
  if (Object.hasOwn(choices, value)) {
    const chosen = choices[value]
    if (chosen === null || chosen === undefined) return { value, id: null, how: 'skipped' }
    return candidates.some((candidate) => candidate.id === chosen) ? { value, id: chosen, how: 'chosen' } : { value, id: null, how: 'none' }
  }
  const key = looseKey(value)
  const steps: Array<[ImportValueMatch['how'], (candidate: Candidate) => boolean]> = [
    ['exact', (candidate) => candidate.name === value],
    ['loose', (candidate) => looseKey(candidate.name) === key],
    ['email', (candidate) => candidate.email !== undefined && candidate.email.toLowerCase() === key],
  ]
  for (const [how, test] of steps) {
    const found = only(candidates.filter(test))
    if (found === 'ambiguous') return { value, id: null, how: 'ambiguous' }
    if (found) return { value, id: found.id, how }
  }
  return { value, id: null, how: 'none' }
}

/** Matches each distinct value once, however many rows repeat it. */
export function matcher(candidates: readonly Candidate[], choices: Readonly<Record<string, string | null>>) {
  const seen = new Map<string, ImportValueMatch>()
  return {
    match(value: string): ImportValueMatch {
      let found = seen.get(value)
      if (!found) {
        found = matchValue(value, candidates, choices)
        seen.set(value, found)
      }
      return found
    },
    all: () => [...seen.values()],
  }
}
