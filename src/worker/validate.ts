import { zValidator } from '@hono/zod-validator'
import type { z } from 'zod'
import { fieldErrors } from '../shared/schemas.ts'
import { refuse } from './app.ts'

/** Parses the JSON body with a schema from `src/shared/schemas.ts`. Read it with `c.req.valid('json')`. */
export function body<Schema extends z.ZodType>(schema: Schema) {
  return zValidator('json', schema, (result, c) => {
    if (result.success) return
    const fields = fieldErrors(result.error)
    return refuse(c, 400, 'invalid', Object.values(fields)[0] ?? 'Check the form and try again.', fields)
  })
}

/** Parses the query string with a schema from `src/shared/schemas.ts`. Read it with `c.req.valid('query')`. */
export function query<Schema extends z.ZodType>(schema: Schema) {
  return zValidator('query', schema, (result, c) => {
    if (result.success) return
    const fields = fieldErrors(result.error)
    return refuse(c, 400, 'invalid', Object.values(fields)[0] ?? 'Check the address and try again.', fields)
  })
}
