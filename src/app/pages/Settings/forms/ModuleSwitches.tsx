import { MODULES, MODULE_REGISTRY, normalizeModules, type ModuleId } from '../../../../shared/modules.ts'
import { Switch } from '../../../ui/index.ts'
import styles from './forms.module.css'

export interface ModuleSwitchesProps {
  modules: readonly ModuleId[]
  onChange: (modules: ModuleId[]) => void
  disabled?: boolean
}

/** One switch per entry in the module registry. A module whose requirement is off cannot be switched on. */
export function ModuleSwitches({ modules, onChange, disabled = false }: ModuleSwitchesProps) {
  return (
    <ul className={styles.modules}>
      {MODULES.map((id) => {
        const definition = MODULE_REGISTRY[id]
        const missing = definition.requires.filter((required) => !modules.includes(required))
        return (
          <li key={id}>
            <Switch
              trailing
              name={`module.${id}`}
              checked={modules.includes(id)}
              disabled={disabled || missing.length > 0}
              onChange={(checked) =>
                onChange(normalizeModules(checked ? [...modules, id] : modules.filter((other) => other !== id)))
              }
              label={definition.label}
              description={
                missing.length > 0
                  ? `Needs ${missing.map((required) => MODULE_REGISTRY[required].label).join(' and ')} switched on.`
                  : definition.description
              }
            />
          </li>
        )
      })}
    </ul>
  )
}
