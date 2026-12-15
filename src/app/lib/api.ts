import type { ApiError } from '../../shared/api.ts'
import type { Conflict } from '../../shared/conflicts.ts'
import { ACTING_HEADER } from '../../shared/domain.ts'
import { askForPin, currentActing, noteAction, onSharedDevice } from './pinGate.ts'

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

function isApiError(value: unknown): value is ApiError {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false
  const { error } = value
  return typeof error === 'object' && error !== null && 'code' in error && 'message' in error
}

type ApiInit = Omit<RequestInit, 'body'> & {
  body?: unknown
  /**
   * On a shared device, the person this request belongs to. It is sent only while they are acting, the Worker
   * refuses it once someone else is, and a refusal for want of a PIN does not ask for one: the next person's PIN
   * must never send what the last person did.
   */
  actingAs?: string
}

/**
 * Calls the JSON API under /api. Throws ApiRequestError on any non-2xx answer.
 * On a shared device, an action the Worker refuses for want of a PIN asks for
 * one and is sent once more, unless it belongs to a person by `actingAs`.
 */
export async function api<T>(path: string, { actingAs, ...init }: ApiInit = {}): Promise<T> {
  const owned = actingAs !== undefined && onSharedDevice()
  if (owned && currentActing()?.personId !== actingAs) {
    throw new ApiRequestError(409, 'acting_changed', 'Someone else is using this device now, so this was not saved.')
  }
  const request = owned ? { ...init, headers: { ...init.headers, [ACTING_HEADER]: actingAs } } : init
  try {
    const answer = await send<T>(path, request)
    if (init.method && init.method !== 'GET') noteAction()
    return answer
  } catch (error) {
    if (owned || !(error instanceof ApiRequestError) || error.code !== 'pin_required' || !(await askForPin())) throw error
    return send<T>(path, request)
  }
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
      throw new ApiRequestError(response.status, payload.error.code, payload.error.message, payload.error.fields, payload.error.conflicts)
    }
    throw new ApiRequestError(response.status, 'unknown', 'The server did not answer as expected.')
  }
  return payload as T
}
