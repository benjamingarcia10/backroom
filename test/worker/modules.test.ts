import { describe, expect, it } from 'vitest'
import { DEFAULT_MODULES, MODULES, MODULE_REGISTRY, dependentsOf, normalizeModules } from '../../src/shared/modules.ts'

describe('module registry', () => {
  it('describes every module and only requires modules that exist', () => {
    for (const id of MODULES) {
      const definition = MODULE_REGISTRY[id]
      expect(definition.label, id).not.toBe('')
      expect(definition.description, id).not.toBe('')
      for (const required of definition.requires) expect(MODULES, `${id} requires ${required}`).toContain(required)
    }
  })

  it('stores a choice in registry order without unknown ids or duplicates', () => {
    expect(normalizeModules(['handbook', 'schedule', 'nope', 'handbook', 7])).toEqual(['schedule', 'handbook'])
  })

  it('switches off a module whose requirement is off', () => {
    expect(normalizeModules(['time_off', 'trades', 'hours', 'calendar_sync', 'tasks'])).toEqual(['tasks'])
    expect(dependentsOf('schedule')).toEqual(['time_off', 'trades', 'hours', 'calendar_sync'])
  })

  it('offers defaults that are already consistent', () => {
    expect(normalizeModules(DEFAULT_MODULES)).toEqual(DEFAULT_MODULES)
  })
})
