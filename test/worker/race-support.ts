import { env } from 'cloudflare:workers'
import { api } from '../../src/worker/api.ts'
import { useApp } from './support.ts'

/**
 * Serves requests with a database that runs `write` once, just before the
 * first batch holding a statement whose SQL matches `pattern`. That is where
 * a request sent by someone else at the same moment could land: after the
 * route read what it checks, before its own write.
 */
export function raceBeforeBatch(pattern: RegExp, write: () => Promise<unknown>): void {
  let armed = true
  const inners = new WeakMap<object, { inner: D1PreparedStatement; query: string }>()
  const statement = (inner: D1PreparedStatement, query: string): D1PreparedStatement => {
    const outer = new Proxy(inner, {
      get(target, key) {
        if (key === 'bind') return (...values: unknown[]) => statement(target.bind(...values), query)
        const value: unknown = Reflect.get(target, key, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    inners.set(outer, { inner, query })
    return outer
  }
  const db = new Proxy(env.DB, {
    get(target, key) {
      if (key === 'prepare') return (query: string) => statement(target.prepare(query), query)
      if (key === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          const found = statements.map((each) => inners.get(each))
          if (armed && found.some((each) => each && pattern.test(each.query))) {
            armed = false
            await write()
          }
          return target.batch(statements.map((each, index) => found[index]?.inner ?? each))
        }
      }
      const value: unknown = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const racing = { ...env, DB: db }
  useApp({ fetch: (request) => api.fetch(request, racing) })
}
