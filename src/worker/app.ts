import { Hono } from 'hono'

export interface AppEnv {
  Bindings: Env
}

export function router() {
  return new Hono<AppEnv>()
}
