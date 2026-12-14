import { useCallback, useRef, useState } from 'react'
import type { z } from 'zod'
import { fieldErrors, type FieldErrors } from '../../shared/schemas.ts'
import { ApiRequestError } from './api.ts'

/** Moves focus to the first field marked invalid, in reading order. Call it after the errors have rendered. */
export function focusFirstInvalid(container: ParentNode | null = document) {
  requestAnimationFrame(() => {
    const field = container?.querySelector<HTMLElement>('[aria-invalid="true"]')
    field?.focus()
    field?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  })
}

export interface FormErrors {
  errors: FieldErrors
  /** The message for one field, by its dotted path. */
  error: (path: string) => string | undefined
  /** Checks a value against its schema. Returns the parsed value, or null after showing each field's message. */
  check: <Schema extends z.ZodType>(schema: Schema, value: unknown) => z.output<Schema> | null
  /** Shows the messages a refused save came back with. Returns false when the error carried none. */
  showServerErrors: (error: unknown) => boolean
  /** Clears one field's message once the person starts to fix it. */
  clear: (path: string) => void
  set: (errors: FieldErrors) => void
  /** Put this on the element that wraps the fields, so focus can find the first invalid one inside it. */
  ref: (element: HTMLElement | null) => void
}

/** Field messages for one form, from the same schema the Worker checks the body with. */
export function useFormErrors(): FormErrors {
  const [errors, setErrors] = useState<FieldErrors>({})
  const container = useRef<HTMLElement | null>(null)
  const ref = useCallback((element: HTMLElement | null) => {
    container.current = element
  }, [])

  const show = useCallback((next: FieldErrors) => {
    setErrors(next)
    if (Object.keys(next).length > 0) focusFirstInvalid(container.current)
  }, [])

  const check = useCallback<FormErrors['check']>(
    (schema, value) => {
      const result = schema.safeParse(value)
      if (result.success) {
        setErrors({})
        return result.data
      }
      show(fieldErrors(result.error))
      return null
    },
    [show],
  )

  const showServerErrors = useCallback(
    (error: unknown) => {
      if (!(error instanceof ApiRequestError) || Object.keys(error.fields).length === 0) return false
      show(error.fields)
      return true
    },
    [show],
  )

  const clear = useCallback((path: string) => {
    setErrors((current) => {
      if (!(path in current)) return current
      const { [path]: _cleared, ...rest } = current
      return rest
    })
  }, [])

  return { errors, error: (path) => errors[path], check, showServerErrors, clear, set: show, ref }
}

/** A sentence for a toast when a save fails for a reason no field explains. */
export function failureMessage(error: unknown): string {
  return error instanceof ApiRequestError ? error.message : 'That did not save. Check your connection and try again.'
}
