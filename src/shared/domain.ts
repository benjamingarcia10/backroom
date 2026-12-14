export const ROLES = ['staff', 'manager', 'owner'] as const
export type Role = (typeof ROLES)[number]

export function roleAtLeast(role: Role, required: Role): boolean {
  return ROLES.indexOf(role) >= ROLES.indexOf(required)
}

export const PERSON_STATES = ['invited', 'active', 'removed'] as const
export type PersonState = (typeof PERSON_STATES)[number]

export const PAY_PERIODS = ['weekly', 'biweekly', 'semimonthly', 'monthly'] as const
export type PayPeriod = (typeof PAY_PERIODS)[number]

export const MODULES = [
  'schedule',
  'time_off',
  'trades',
  'hours',
  'tasks',
  'checklists',
  'shift_log',
  'announcements',
  'handbook',
  'calendar_sync',
] as const
export type ModuleId = (typeof MODULES)[number]

export function isModuleId(value: unknown): value is ModuleId {
  return typeof value === 'string' && (MODULES as readonly string[]).includes(value)
}
