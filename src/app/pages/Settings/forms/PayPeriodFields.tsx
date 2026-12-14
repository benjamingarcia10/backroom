import { PAY_PERIODS } from '../../../../shared/domain.ts'
import {
  PAY_PERIOD_HINTS,
  PAY_PERIOD_LABELS,
  payPeriodContaining,
  payPeriodNeedsAnchor,
} from '../../../../shared/payPeriod.ts'
import { formatDateRange, isIsoDate, weekStartOf, type IsoDate } from '../../../../shared/time.ts'
import type { FormErrors } from '../../../lib/form.ts'
import { Field, Input } from '../../../ui/index.ts'
import type { BusinessForm } from './drafts.ts'
import styles from './forms.module.css'

export interface PayPeriodFieldsProps {
  form: BusinessForm
  onChange: (form: BusinessForm) => void
  errors: FormErrors
  prefix?: string
  /** Today on the business clock, for the preview of the current period. */
  today: IsoDate
}

/** How often people are paid, and the first day of a period where the calendar does not decide it. */
export function PayPeriodFields({ form, onChange, errors, prefix = '', today }: PayPeriodFieldsProps) {
  const needsAnchor = payPeriodNeedsAnchor(form.payPeriod)
  const anchor = isIsoDate(form.payPeriodAnchor) ? form.payPeriodAnchor : null
  const current =
    !needsAnchor || anchor ? payPeriodContaining(today, { payPeriod: form.payPeriod, payPeriodAnchor: anchor }) : null

  return (
    <div className={styles.stack}>
      <fieldset className={styles.group}>
        <legend className={styles.legend}>Pay period</legend>
        <div className={styles.choices}>
          {PAY_PERIODS.map((payPeriod) => (
            <label key={payPeriod} className={styles.choice}>
              <input
                type="radio"
                name={`${prefix}payPeriod`}
                value={payPeriod}
                checked={form.payPeriod === payPeriod}
                onChange={() => {
                  errors.clear(`${prefix}payPeriodAnchor`)
                  onChange({
                    ...form,
                    payPeriod,
                    payPeriodAnchor: form.payPeriodAnchor || weekStartOf(today, form.weekStart),
                  })
                }}
              />
              <span className={styles.choiceLabel}>{PAY_PERIOD_LABELS[payPeriod]}</span>
              <span className={styles.choiceHint}>{PAY_PERIOD_HINTS[payPeriod]}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {needsAnchor && (
        <Field
          label="First day of a pay period"
          hint="Any period's first day works, past or coming. The app counts from it."
          error={errors.error(`${prefix}payPeriodAnchor`)}
          required
        >
          <Input
            type="date"
            name={`${prefix}payPeriodAnchor`}
            value={form.payPeriodAnchor}
            onChange={(event) => {
              errors.clear(`${prefix}payPeriodAnchor`)
              onChange({ ...form, payPeriodAnchor: event.target.value })
            }}
            required
          />
        </Field>
      )}

      {current && (
        <p className={styles.note} data-testid="pay-period-preview">
          The current pay period is {formatDateRange(current, 'short')}.
        </p>
      )}
    </div>
  )
}
