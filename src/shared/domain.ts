export { MODULES, isModuleId, type ModuleId } from './modules.ts'

export const ROLES = ['staff', 'manager', 'owner'] as const
export type Role = (typeof ROLES)[number]

export const ROLE_LABELS: Record<Role, string> = { staff: 'Staff', manager: 'Manager', owner: 'Owner' }

export function roleAtLeast(role: Role, required: Role): boolean {
  return ROLES.indexOf(role) >= ROLES.indexOf(required)
}

export const PERSON_STATES = ['invited', 'active', 'removed'] as const
export type PersonState = (typeof PERSON_STATES)[number]

export const PAY_PERIODS = ['weekly', 'biweekly', 'semimonthly', 'monthly'] as const
export type PayPeriod = (typeof PAY_PERIODS)[number]

/**
 * Who may manage whom. An owner manages everyone. A manager manages staff
 * only, so a manager can never hand out or take away a manager or owner role.
 */
export function assignableRoles(actor: Role): Role[] {
  if (actor === 'owner') return [...ROLES]
  if (actor === 'manager') return ['staff']
  return []
}

export function canManage(actor: Role, target: Role): boolean {
  return assignableRoles(actor).includes(target)
}

/** Staff see their own hours. Managers and owners see everyone's. */
export function canSeeHoursOf(viewer: { role: Role; personId: string }, personId: string): boolean {
  return viewer.personId === personId || roleAtLeast(viewer.role, 'manager')
}

/** A week of one location's schedule. Staff see a week only once it is published. */
export const WEEK_STATES = ['draft', 'published'] as const
export type WeekState = (typeof WEEK_STATES)[number]

/**
 * A post shows until the end of its last day in the business time zone. The
 * routes apply the same rule in SQL as `expires_on IS NULL OR expires_on >= today`.
 */
export function announcementIsLive(expiresOn: string | null, today: string): boolean {
  return expiresOn === null || expiresOn >= today
}
