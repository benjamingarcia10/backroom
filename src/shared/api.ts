import type { ModuleId, PayPeriod, Role } from './domain.ts'

export interface HealthResponse {
  ok: true
  migrations: number
}

export interface BusinessSummary {
  name: string
  timeZone: string
  weekStart: number
  payPeriod: PayPeriod
  modules: ModuleId[]
}

export interface Viewer {
  personId: string
  displayName: string
  role: Role
}

export interface BootstrapResponse {
  /** Null until the setup wizard has run. */
  business: BusinessSummary | null
  /** Null when nobody is signed in. */
  viewer: Viewer | null
}

export interface ApiError {
  error: { code: string; message: string }
}
