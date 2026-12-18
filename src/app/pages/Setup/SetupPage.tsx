import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, Check, Plus, Trash2 } from 'lucide-react'
import { useNavigate } from 'react-router'
import { DEFAULT_MODULES, type ModuleId } from '../../../shared/modules.ts'
import { fieldErrors, setupSchema, type SetupDraft } from '../../../shared/schemas.ts'
import { todayIn } from '../../../shared/time.ts'
import { api } from '../../lib/api.ts'
import { bootstrapQuery, signOut, useBootstrap } from '../../lib/bootstrap.ts'
import { failureMessage, useFormErrors } from '../../lib/form.ts'
import { PRODUCT_NAME } from '../../shell/product.ts'
import { Button, Field, Input, Switch, useToast } from '../../ui/index.ts'
import { BusinessFields } from '../Settings/forms/BusinessFields.tsx'
import {
  browserTimeZone,
  newBusinessForm,
  newLocationForm,
  newShiftTemplateForm,
  suggestedShiftTemplates,
  toLocationInput,
  toShiftTemplateInput,
  type BusinessForm,
  type LocationForm,
  type ShiftTemplateForm,
} from '../Settings/forms/drafts.ts'
import { LocationFields } from '../Settings/forms/LocationFields.tsx'
import { ModuleSwitches } from '../Settings/forms/ModuleSwitches.tsx'
import { PayPeriodFields } from '../Settings/forms/PayPeriodFields.tsx'
import { ShiftTemplateFields } from '../Settings/forms/ShiftTemplateFields.tsx'
import styles from './SetupPage.module.css'

interface Answers {
  ownerName: string
  business: BusinessForm
  locations: LocationForm[]
  shiftTemplates: ShiftTemplateForm[]
  /** False until the person edits the shifts, so the suggestion can follow the opening hours. */
  shiftsEdited: boolean
  modules: ModuleId[]
  /** Empty checklists to start each location with. Steps are added later in Settings. */
  checklists?: string[]
}

/** The checklists the wizard offers. The owner can switch either off, and name others later in Settings. */
const OFFERED_CHECKLISTS = ['Opening', 'Closing'] as const

const STEPS = [
  { id: 'business', title: 'Tell us about your business', lead: 'You can change any of this later in Settings.' },
  { id: 'pay', title: 'How often do you pay people?', lead: 'Hours are added up for each pay period.' },
  { id: 'locations', title: 'Where does the team work?', lead: 'Add each place and the hours it is open.' },
  { id: 'shifts', title: 'What are your usual shifts?', lead: 'Managers drop these onto the schedule. Skip this if every week is different.' },
  { id: 'features', title: 'Choose what to use', lead: 'Switch off anything you do not need. It stays out of everyone’s way until you turn it on.' },
] as const

/** The step that asks for a field, by the field's path in the request body. */
function stepOfField(path: string): number {
  if (path.startsWith('business.payPeriod')) return 1
  if (path.startsWith('locations')) return 2
  if (path.startsWith('shiftTemplates')) return 3
  if (path.startsWith('modules')) return 4
  return 0
}

const STORAGE_KEY = 'backroom.setup'

function startingAnswers(ownerName: string): Answers {
  const today = todayIn(browserTimeZone())
  return {
    ownerName,
    business: newBusinessForm(today),
    locations: [newLocationForm()],
    shiftTemplates: [],
    shiftsEdited: false,
    modules: DEFAULT_MODULES,
    checklists: [...OFFERED_CHECKLISTS],
  }
}

/** Answers typed so far survive a reload, and go away with the tab. */
function savedAnswers(): Answers | null {
  try {
    const saved = sessionStorage.getItem(STORAGE_KEY)
    if (!saved) return null
    const answers = JSON.parse(saved) as Answers
    // Answers saved before usual shifts had days come back without them, and the day picker needs a list.
    const shiftTemplates = answers.shiftTemplates.map((shift) => ({ ...shift, weekdays: shift.weekdays ?? [0, 1, 2, 3, 4, 5, 6] }))
    return { ...answers, shiftTemplates }
  } catch {
    return null
  }
}

function toRequest(answers: Answers): SetupDraft {
  return {
    ownerName: answers.ownerName,
    business: answers.business,
    locations: answers.locations.map(toLocationInput),
    shiftTemplates: answers.shiftTemplates.map(toShiftTemplateInput),
    modules: answers.modules,
    checklists: answers.modules.includes('tasks') ? (answers.checklists ?? []) : [],
  }
}

export default function SetupPage() {
  const viewer = useBootstrap().data?.viewer
  const [answers, setAnswers] = useState<Answers>(() => savedAnswers() ?? startingAnswers(viewer?.displayName ?? ''))
  const [step, setStep] = useState(0)
  const [direction, setDirection] = useState<'forward' | 'back'>('forward')
  const errors = useFormErrors()
  const heading = useRef<HTMLHeadingElement>(null)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const toast = useToast()
  const current = STEPS[step] ?? STEPS[0]
  const last = step === STEPS.length - 1
  const today = todayIn(answers.business.timeZone)

  useEffect(() => {
    document.title = `Set up · ${PRODUCT_NAME}`
  }, [])

  useEffect(() => {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(answers))
    } catch {
      // Private browsing can refuse storage. The wizard still works, it just forgets on reload.
    }
  }, [answers])

  const finish = useMutation({
    mutationFn: (body: unknown) => api('/setup', { method: 'POST', body }),
    onSuccess: async () => {
      sessionStorage.removeItem(STORAGE_KEY)
      await queryClient.invalidateQueries({ queryKey: bootstrapQuery.queryKey })
      toast({ message: `${answers.business.name.trim()} is set up.`, tone: 'success' })
      await navigate('/', { replace: true })
    },
    onError: (error) => {
      if (!errors.showServerErrors(error)) toast({ message: failureMessage(error), tone: 'danger' })
    },
  })

  function update(change: Partial<Answers>) {
    setAnswers((before) => ({ ...before, ...change }))
  }

  function go(to: number) {
    setDirection(to > step ? 'forward' : 'back')
    setStep(to)
    requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true })
      window.scrollTo({ top: 0 })
    })
  }

  function next(event: FormEvent) {
    event.preventDefault()
    const result = setupSchema.safeParse(toRequest(answers))
    const found = result.success ? {} : fieldErrors(result.error)
    const here = Object.fromEntries(Object.entries(found).filter(([path]) => stepOfField(path) === step))

    if (Object.keys(here).length > 0) {
      errors.set(here)
      return
    }
    if (!last) {
      errors.set({})
      if (step === 2 && !answers.shiftsEdited) update({ shiftTemplates: suggestedShiftTemplates(answers.locations[0]) })
      go(step + 1)
      return
    }
    if (!result.success) {
      // A later answer can break an earlier one, so the last step sends the person back to it.
      const firstStep = Math.min(...Object.keys(found).map(stepOfField))
      go(firstStep)
      errors.set(Object.fromEntries(Object.entries(found).filter(([path]) => stepOfField(path) === firstStep)))
      return
    }
    finish.mutate(result.data)
  }

  function setLocation(index: number, location: LocationForm) {
    update({ locations: answers.locations.map((before, position) => (position === index ? location : before)) })
  }

  function setShift(index: number, shift: ShiftTemplateForm) {
    update({
      shiftsEdited: true,
      shiftTemplates: answers.shiftTemplates.map((before, position) => (position === index ? shift : before)),
    })
  }

  return (
    <div className={styles.page}>
      <header className={styles.top}>
        <div className={styles.brand}>
          <span className={styles.mark} aria-hidden="true">
            {PRODUCT_NAME.charAt(0)}
          </span>
          {PRODUCT_NAME}
        </div>
        <Button size="sm" variant="ghost" onClick={() => void signOut()}>
          Sign out
        </Button>
      </header>

      <form
        className={styles.form}
        onSubmit={next}
        noValidate
        aria-labelledby="setup-step-title"
        ref={errors.ref}
      >
        <div className={styles.progress}>
          <p className={styles.count} data-testid="setup-progress">
            Step {step + 1} of {STEPS.length}
          </p>
          <ol className={styles.segments} aria-hidden="true">
            {STEPS.map((entry, index) => (
              <li key={entry.id} className={styles.segment} data-state={index < step ? 'done' : index === step ? 'current' : 'todo'} />
            ))}
          </ol>
        </div>

        <div key={current.id} className={styles.step} data-direction={direction}>
          <h1 id="setup-step-title" className={styles.title} tabIndex={-1} ref={heading}>
            {current.title}
          </h1>
          <p className={styles.lead}>{current.lead}</p>

          {step === 0 && (
            <div className={styles.panel}>
              <Field label="Your name" hint="How the team sees you on the schedule." error={errors.error('ownerName')} required>
                <Input
                  name="ownerName"
                  value={answers.ownerName}
                  onChange={(event) => {
                    errors.clear('ownerName')
                    update({ ownerName: event.target.value })
                  }}
                  autoComplete="name"
                  enterKeyHint="next"
                  maxLength={80}
                  required
                />
              </Field>
              <BusinessFields form={answers.business} onChange={(business) => update({ business })} errors={errors} prefix="business." />
            </div>
          )}

          {step === 1 && (
            <div className={styles.panel}>
              <PayPeriodFields
                form={answers.business}
                onChange={(business) => update({ business })}
                errors={errors}
                prefix="business."
                today={today}
              />
            </div>
          )}

          {step === 2 && (
            <>
              {answers.locations.map((location, index) => (
                <section key={location.key} className={styles.panel} aria-label={location.name.trim() || `Location ${index + 1}`}>
                  {answers.locations.length > 1 && (
                    <div className={styles.panelHead}>
                      <h2 className={styles.panelTitle}>Location {index + 1}</h2>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Trash2 aria-hidden="true" />}
                        onClick={() => {
                          errors.set({})
                          update({ locations: answers.locations.filter((_, position) => position !== index) })
                        }}
                      >
                        Remove
                      </Button>
                    </div>
                  )}
                  <LocationFields
                    form={location}
                    onChange={(changed) => setLocation(index, changed)}
                    errors={errors}
                    prefix={`locations.${index}.`}
                    weekStart={answers.business.weekStart}
                  />
                </section>
              ))}
              <Button
                icon={<Plus aria-hidden="true" />}
                onClick={() => update({ locations: [...answers.locations, newLocationForm()] })}
              >
                Add another location
              </Button>
            </>
          )}

          {step === 3 && (
            <>
              {answers.shiftTemplates.map((shift, index) => (
                <section key={shift.key} className={styles.panel} aria-label={shift.name.trim() || `Shift ${index + 1}`}>
                  <ShiftTemplateFields
                    form={shift}
                    onChange={(changed) => setShift(index, changed)}
                    errors={errors}
                    weekStart={answers.business.weekStart}
                    prefix={`shiftTemplates.${index}.`}
                  />
                  <div className={styles.panelFoot}>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Trash2 aria-hidden="true" />}
                      onClick={() => {
                        errors.set({})
                        update({
                          shiftsEdited: true,
                          shiftTemplates: answers.shiftTemplates.filter((_, position) => position !== index),
                        })
                      }}
                    >
                      Remove shift
                    </Button>
                  </div>
                </section>
              ))}
              <Button
                icon={<Plus aria-hidden="true" />}
                onClick={() => update({ shiftsEdited: true, shiftTemplates: [...answers.shiftTemplates, newShiftTemplateForm()] })}
              >
                Add a shift
              </Button>
            </>
          )}

          {step === 4 && (
            <>
              <div className={styles.panel}>
                <ModuleSwitches modules={answers.modules} onChange={(modules) => update({ modules })} />
              </div>
              {answers.modules.includes('tasks') && (
                <section className={styles.panel} aria-labelledby="setup-checklists">
                  <div>
                    <h2 id="setup-checklists" className={styles.panelTitle}>
                      Start with these checklists
                    </h2>
                    <p className={styles.panelNote}>Add their steps in Settings once you are set up.</p>
                  </div>
                  {OFFERED_CHECKLISTS.map((name) => {
                    const chosen = answers.checklists ?? []
                    return (
                      <Switch
                        key={name}
                        trailing
                        name={`checklist.${name}`}
                        label={`${name} checklist`}
                        checked={chosen.includes(name)}
                        onChange={(on) => update({ checklists: on ? [...chosen, name] : chosen.filter((other) => other !== name) })}
                      />
                    )
                  })}
                </section>
              )}
            </>
          )}
        </div>

        <footer className={styles.actions}>
          <div className={styles.actionsInner}>
            {step > 0 ? (
              <Button
                icon={<ArrowLeft aria-hidden="true" />}
                onClick={() => {
                  errors.set({})
                  go(step - 1)
                }}
              >
                Back
              </Button>
            ) : (
              <span />
            )}
            <Button type="submit" variant="primary" loading={finish.isPending} icon={last ? <Check aria-hidden="true" /> : undefined}>
              {last ? 'Finish setup' : 'Continue'}
              {!last && <ArrowRight aria-hidden="true" />}
            </Button>
          </div>
        </footer>
      </form>
    </div>
  )
}
