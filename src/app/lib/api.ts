import type { ApiError } from '../../shared/api.ts'
import type { Conflict } from '../../shared/conflicts.ts'
import { ACTING_HEADER } from '../../shared/domain.ts'
import { currentActing, noteAction, onSharedDevice } from './pinGate.ts'

export class ApiRequestError extends Error {
  readonly status: number
  readonly code: string
  /** One message per field of the request body, keyed by its dotted path. */
  readonly fields: Record<string, string>
  /** What stands in the way of a shift, when the code is `conflicts`. */
  readonly conflicts: Conflict[]

  constructor(status: number, code: string, message: string, fields: Record<string, string> = {}, conflicts: Conflict[] = []) {
    super(message)
    this.name = 'ApiRequestError'
    this.status = status
    this.code = code
    this.fields = fields
    this.conflicts = conflicts
  }
}

export const SIGNED_OUT_EVENT = 'backroom:signed-out'
/** Fired when the Worker says a section is switched off, so the page reads bootstrap again and leaves it. */
export const MODULE_OFF_EVENT = 'backroom:module-off'

function isApiError(value: unknown): value is ApiError {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false
  const { error } = value
  return typeof error === 'object' && error !== null && 'code' in error && 'message' in error
}

type ApiInit = Omit<RequestInit, 'body'> & {
  body?: unknown
  /**
   * On a shared device, the person this request belongs to, from `claimChange` when they made the change, and sent
   * in ACTING_HEADER. The Worker refuses a change that names nobody, or someone who is no longer acting. Null marks a
   * change that is no person's, such as entering a PIN. On a person's own session it is not sent.
   */
  actingAs?: string | null
}

const SAFE_METHODS = new Set(['GET', 'HEAD'])

/**
 * Calls the JSON API under /api. Throws ApiRequestError on any non-2xx answer.
 * No answer opens the PIN prompt: a request may be a retry the person who made
 * it is no longer here for.
 */
export async function api<T>(path: string, { actingAs, ...init }: ApiInit = {}): Promise<T> {
  const changes = !SAFE_METHODS.has(init.method ?? 'GET')
  const device = onSharedDevice()
  if (device && changes && actingAs === undefined) throw new Error(`A change on a shared device names nobody: ${init.method} ${path}`)
  const owner = device && typeof actingAs === 'string' ? actingAs : null
  if (owner !== null && currentActing()?.personId !== owner) {
    throw new ApiRequestError(409, 'acting_changed', 'Someone else is using this device now, so this was not saved.')
  }
  const request = owner !== null ? { ...init, headers: { ...init.headers, [ACTING_HEADER]: owner } } : init
  const answer = await send<T>(path, request)
  if (owner !== null && changes) noteAction(owner)
  return answer
}

async function send<T>(path: string, init: Omit<RequestInit, 'body'> & { body?: unknown }): Promise<T> {
  const { body, headers, ...rest } = init
  const response = await fetch(`/api${path}`, {
    ...rest,
    headers: {
      accept: 'application/json',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    // Any 401 means the session is gone: it expired, or the person was removed.
    if (response.status === 401) window.dispatchEvent(new Event(SIGNED_OUT_EVENT))
    if (isApiError(payload)) {
      if (payload.error.code === 'module_off') window.dispatchEvent(new Event(MODULE_OFF_EVENT))
      throw new ApiRequestError(response.status, payload.error.code, payload.error.message, payload.error.fields, payload.error.conflicts)
    }
    throw new ApiRequestError(response.status, 'unknown', 'The server did not answer as expected.')
  }
  return payload as T
}
