/**
 * Every optional part of the app. The navigation, the route guard and the
 * settings page all read this one list. A later phase adds behaviour behind
 * an id that already exists here, and only adds an entry for a new module.
 */
export const MODULES = [
  'schedule',
  'time_off',
  'trades',
  'hours',
  'tasks',
  'shift_log',
  'announcements',
  'handbook',
  'calendar_sync',
  'shared_devices',
] as const

export type ModuleId = (typeof MODULES)[number]

export interface ModuleDefinition {
  label: string
  /** One sentence for the owner, shown beside the switch. */
  description: string
  /** Modules that must be on for this one to work. Switching one of them off switches this off too. */
  requires: readonly ModuleId[]
  /** Whether the setup wizard starts with it switched on. */
  defaultOn: boolean
}

export const MODULE_REGISTRY: Record<ModuleId, ModuleDefinition> = {
  schedule: {
    label: 'Schedule',
    description: 'Build each week from shift templates and publish it to the team.',
    requires: [],
    defaultOn: true,
  },
  time_off: {
    label: 'Time off',
    description: 'Staff set their availability and request days off for a manager to approve.',
    requires: ['schedule'],
    defaultOn: true,
  },
  trades: {
    label: 'Trades and cover',
    description: 'Staff offer a shift to a coworker, and a manager approves the swap.',
    requires: ['schedule'],
    defaultOn: true,
  },
  hours: {
    label: 'Hours',
    description: 'Add up scheduled hours per pay period and export them for payroll.',
    requires: ['schedule'],
    defaultOn: true,
  },
  tasks: {
    label: 'Tasks and checklists',
    description: 'Assign tasks to a day or a shift, and run opening and closing checklists.',
    requires: [],
    defaultOn: true,
  },
  shift_log: {
    label: 'Shift log',
    description: 'Staff record counts and notes during a shift, in fields you define.',
    requires: [],
    defaultOn: true,
  },
  announcements: {
    label: 'Announcements',
    description: 'Post news to the team and see who has read it.',
    requires: [],
    defaultOn: true,
  },
  handbook: {
    label: 'Handbook',
    description: 'Keep procedures and policies as pages the team can look up.',
    requires: [],
    defaultOn: true,
  },
  calendar_sync: {
    label: 'Google Calendar sync',
    description: 'Send each person their shifts as a read-only Google calendar.',
    requires: ['schedule'],
    defaultOn: false,
  },
  shared_devices: {
    label: 'Shared devices',
    description: 'Keep a store tablet signed in, with each person identified by a short PIN.',
    requires: [],
    defaultOn: false,
  },
}

export const DEFAULT_MODULES: ModuleId[] = MODULES.filter((id) => MODULE_REGISTRY[id].defaultOn)

export function isModuleId(value: unknown): value is ModuleId {
  return typeof value === 'string' && (MODULES as readonly string[]).includes(value)
}

/**
 * The stored form of a module choice: registry order, no duplicates, and no
 * module whose requirement is switched off.
 */
export function normalizeModules(chosen: readonly unknown[]): ModuleId[] {
  const on = new Set(chosen.filter(isModuleId))
  let changed = true
  while (changed) {
    changed = false
    for (const id of on) {
      if (MODULE_REGISTRY[id].requires.some((required) => !on.has(required))) {
        on.delete(id)
        changed = true
      }
    }
  }
  return MODULES.filter((id) => on.has(id))
}

/** The modules that stop working when `id` is switched off. */
export function dependentsOf(id: ModuleId): ModuleId[] {
  return MODULES.filter((other) => MODULE_REGISTRY[other].requires.includes(id))
}

/**
 * The modules a shared device shows: Today with its checklists, tasks and the
 * shift log of whoever entered their PIN, the schedule, and the handbook. The Worker enforces the same limit route by
 * route; this list only keeps the device's pages from asking for the rest.
 */
export const DEVICE_MODULES: readonly ModuleId[] = ['schedule', 'tasks', 'shift_log', 'handbook', 'shared_devices']
