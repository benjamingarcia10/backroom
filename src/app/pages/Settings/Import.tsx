import { useId, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { ArrowLeft, Upload } from 'lucide-react'
import type {
  ImportCommitResponse,
  ImportContextResponse,
  ImportLanding,
  ImportPreviewResponse,
  ImportRowResult,
  ImportValueMatch,
} from '../../../shared/api.ts'
import { CONFLICT_LABELS } from '../../../shared/conflicts.ts'
import {
  autoMapping,
  DEFAULT_MORNING_FROM,
  IMPORT_CHUNK_ROWS,
  importMappingSchema,
  isBlankRecord,
  MAX_CELL,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_COLUMNS,
  MAX_IMPORT_ROWS,
  morningRule,
  parseCsv,
  type ImportChoices,
  type ImportField,
  type ImportMapping,
  type ImportOptions,
} from '../../../shared/importFormat.ts'
import { combineParts } from '../../../shared/importParts.ts'
import { formatDate, formatTimeRange } from '../../../shared/time.ts'
import { api } from '../../lib/api.ts'
import { failureMessage } from '../../lib/form.ts'
import { Badge, Button, Card, EmptyState, Field, Input, PageHeader, SegmentedControl, Select, Skeleton } from '../../ui/index.ts'
import styles from './Import.module.css'

interface LoadedFile {
  name: string
  header: string[]
  rows: Array<{ line: number; cells: string[] }>
}

interface Preview {
  rows: ImportRowResult[]
  people: ImportValueMatch[]
  locations: ImportValueMatch[]
}

type Run = { state: 'idle' } | { state: 'running'; verb: 'Checking' | 'Importing'; done: number; total: number } | { state: 'failed'; message: string }

type Step = 'choose' | 'map' | 'check' | 'done'
const STEPS: Array<[Step, string]> = [
  ['choose', 'Choose a file'],
  ['map', 'Match columns'],
  ['check', 'Check and import'],
  ['done', 'Done'],
]

const FIELD_LABELS: Record<ImportField, [label: string, hint: string]> = {
  date: ['Date', 'The day the shift starts.'],
  person: ['Person', 'Who worked it, by name or email.'],
  start: ['Start time', 'Leave out if one column holds both times.'],
  end: ['End time', 'An end before the start means the next day.'],
  times: ['Start and end in one column', 'Such as 9-5 or 10:15-3:30.'],
  location: ['Location', 'Optional. Rows without one go to the location below.'],
  note: ['Note', 'Optional.'],
}

const chunks = <Item,>(items: readonly Item[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, index * size + size))

const columnsOf = (header: readonly string[]) => header.map((_, index) => ({ key: `column-${index + 1}`, index }))

const columnName = (header: string[], index: number) => `Column ${index + 1}${header[index]?.trim() ? `: ${header[index]?.trim()}` : ''}`

function mergeMatches(into: Map<string, ImportValueMatch>, matches: ImportValueMatch[]) {
  for (const match of matches) if (!into.has(match.value)) into.set(match.value, match)
}

export default function ImportPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const context = useQuery({ queryKey: ['import', 'context'], queryFn: () => api<ImportContextResponse>('/import') })
  const [step, setStep] = useState<Step>('choose')
  const [file, setFile] = useState<LoadedFile | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [mapping, setMapping] = useState<ImportMapping>(autoMapping([]))
  const [mappingErrors, setMappingErrors] = useState<Partial<Record<ImportField, string>>>({})
  const [options, setOptions] = useState<ImportOptions>({ year: null, dayFirst: false, morningFrom: DEFAULT_MORNING_FROM, locationId: null })
  const [choices, setChoices] = useState<ImportChoices>({ people: {}, locations: {} })
  const [choicesChanged, setChoicesChanged] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [understood, setUnderstood] = useState(false)
  const activeLocationCount = context.data?.locations.filter((place) => !place.archived).length ?? 0
  const [run, setRun] = useState<Run>({ state: 'idle' })
  const [result, setResult] = useState<ImportCommitResponse | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)

  const go = (next: Step) => {
    setStep(next)
    requestAnimationFrame(() => heading.current?.focus())
  }

  async function readFile(chosen: File) {
    setFileError(null)
    if (chosen.size > MAX_IMPORT_BYTES) {
      setFileError(`That file is ${(chosen.size / 1_000_000).toFixed(1)} MB. Import a file of up to ${MAX_IMPORT_BYTES / 1_000_000} MB, such as one year at a time.`)
      return
    }
    const records = parseCsv(await chosen.text())
    const [header = [], ...body] = records
    const rows = body.map((cells, index) => ({ line: index + 2, cells })).filter((row) => !isBlankRecord(row.cells))
    if (rows.length === 0) {
      setFileError('That file has no rows under its first line. Choose a CSV file with one shift per row.')
      return
    }
    if (rows.length > MAX_IMPORT_ROWS) {
      setFileError(`That file has ${rows.length.toLocaleString()} rows. Import up to ${MAX_IMPORT_ROWS.toLocaleString()} at a time, such as one year per file.`)
      return
    }
    const oversized = rows.find((row) => row.cells.length > MAX_IMPORT_COLUMNS || row.cells.some((cell) => cell.length > MAX_CELL))
    if (oversized) {
      setFileError(`Row ${oversized.line} has more than ${MAX_IMPORT_COLUMNS} columns or a cell over ${MAX_CELL} characters. Shorten it, or leave that column out of the file.`)
      return
    }
    setFile({ name: chosen.name, header, rows })
    setMapping(autoMapping(header))
    setChoices({ people: {}, locations: {} })
    setPreview(null)
    setResult(null)
    go('map')
  }

  async function check() {
    if (!file) return
    const parsed = importMappingSchema.safeParse(mapping)
    const placeNeeded = mapping.location === null && options.locationId === null && activeLocationCount > 1
    if (!parsed.success || placeNeeded) {
      setMappingErrors({
        ...(parsed.success ? {} : Object.fromEntries(parsed.error.issues.map((issue) => [issue.path[0], issue.message]))),
        ...(placeNeeded ? { location: 'Choose where these shifts were worked.' } : {}),
      })
      if (step !== 'map') go('map')
      return
    }
    setMappingErrors({})
    const parts = chunks(file.rows, IMPORT_CHUNK_ROWS)
    setRun({ state: 'running', verb: 'Checking', done: 0, total: file.rows.length })
    try {
      const rows: ImportRowResult[] = []
      const people = new Map<string, ImportValueMatch>()
      const locations = new Map<string, ImportValueMatch>()
      let done = 0
      for (const part of parts) {
        const answer = await api<ImportPreviewResponse>('/import/preview', {
          method: 'POST',
          body: { mapping, options, choices, rows: part },
        })
        rows.push(...answer.rows)
        mergeMatches(people, answer.people)
        mergeMatches(locations, answer.locations)
        done += part.length
        setRun({ state: 'running', verb: 'Checking', done, total: file.rows.length })
      }
      setPreview({ rows: combineParts(rows), people: [...people.values()], locations: [...locations.values()] })
      setChoicesChanged(false)
      setUnderstood(false)
      setRun({ state: 'idle' })
      if (step !== 'check') go('check')
    } catch (error) {
      setRun({ state: 'failed', message: failureMessage(error) })
    }
  }

  async function importAll() {
    if (!file) return
    const total: ImportCommitResponse = { created: 0, existing: 0, flagged: 0, notImported: 0, lands: { visible: 0, draft: 0, history: 0 } }
    setRun({ state: 'running', verb: 'Importing', done: 0, total: file.rows.length })
    try {
      let done = 0
      for (const part of chunks(file.rows, IMPORT_CHUNK_ROWS)) {
        const answer = await api<ImportCommitResponse>('/import/commit', { method: 'POST', body: { mapping, options, choices, rows: part } })
        total.created += answer.created
        total.existing += answer.existing
        total.flagged += answer.flagged
        total.notImported += answer.notImported
        for (const where of LANDINGS) total.lands[where] += answer.lands[where]
        done += part.length
        setRun({ state: 'running', verb: 'Importing', done, total: file.rows.length })
      }
      setResult(total)
      setRun({ state: 'idle' })
      void queryClient.invalidateQueries({ queryKey: ['schedule'] })
      go('done')
    } catch (error) {
      setRun({ state: 'failed', message: `${failureMessage(error)} Shifts already imported stay. Importing again adds only the rest.` })
    }
  }

  if (context.isPending) {
    return (
      <>
        <PageHeader title="Import schedule history" />
        <Skeleton height="12rem" />
      </>
    )
  }
  if (context.isError) {
    return (
      <>
        <PageHeader title="Import schedule history" />
        <Card>
          <EmptyState title="The importer could not load" action={<Button onClick={() => void context.refetch()}>Try again</Button>}>
            Check your connection, then try again.
          </EmptyState>
        </Card>
      </>
    )
  }

  const { people, locations } = context.data
  const activeLocations = locations.filter((place) => !place.archived)
  const busy = run.state === 'running'

  return (
    <>
      <PageHeader
        title="Import schedule history"
        description="Bring the shifts from your old spreadsheet into Backroom, so past hours and the schedule are in one place."
        actions={
          <Button variant="ghost" icon={<ArrowLeft aria-hidden="true" />} onClick={() => navigate('/settings')}>
            Settings
          </Button>
        }
      />
      <ol className={styles.steps} aria-label="Import steps">
        {STEPS.map(([id, label], index) => (
          <li key={id} aria-current={id === step ? 'step' : undefined} className={styles.stepItem}>
            <span className={styles.stepNumber} aria-hidden="true">
              {index + 1}
            </span>
            {label}
          </li>
        ))}
      </ol>
      <h2 ref={heading} tabIndex={-1} className="visually-hidden">
        {STEPS.find(([id]) => id === step)?.[1]}
      </h2>

      <div className={styles.stack}>
        {step === 'choose' && <ChooseFile error={fileError} onFile={(chosen) => void readFile(chosen)} />}

        {step === 'map' && file && (
          <>
            <Card title="Match your columns" description={`${file.name} has ${file.rows.length.toLocaleString()} rows. Tell Backroom which column holds what.`}>
              <div className={styles.fieldGrid}>
                {(Object.keys(FIELD_LABELS) as ImportField[]).map((field) => (
                  <Field
                    key={field}
                    label={FIELD_LABELS[field][0]}
                    hint={FIELD_LABELS[field][1]}
                    error={field === 'location' && mapping.location === null ? undefined : mappingErrors[field]}
                    required={field === 'date' || field === 'person'}
                  >
                    <Select
                      value={mapping[field] ?? ''}
                      onChange={(event) => setMapping({ ...mapping, [field]: event.target.value === '' ? null : Number(event.target.value) })}
                    >
                      <option value="">Not in my file</option>
                      {columnsOf(file.header).map((column) => (
                        <option key={column.key} value={column.index}>
                          {columnName(file.header, column.index)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                ))}
              </div>
            </Card>
            <SampleTable file={file} />
            <ReadingOptions
              options={options}
              onChange={setOptions}
              locations={activeLocations}
              needsLocation={mapping.location === null}
              error={mappingErrors.location}
            />
            <RunStatus run={run} />
            <div className={styles.actions}>
              <Button variant="secondary" onClick={() => go('choose')} disabled={busy}>
                Choose another file
              </Button>
              <Button variant="primary" onClick={() => void check()} loading={busy}>
                Check the file
              </Button>
            </div>
          </>
        )}

        {step === 'check' && file && preview && (
          <>
            <Summary preview={preview} calendarConnected={context.data.calendarConnected} />
            <Matches
              title="Names to match"
              description="Backroom never adds a person on its own. Choose who each name is, or skip their rows. Someone who has left can still get their past shifts."
              matches={preview.people}
              candidates={people.map((each) => ({ id: each.id, label: each.state === 'removed' ? `${each.name} (has left)` : each.name }))}
              choices={choices.people}
              onChoose={(value, id) => {
                setChoices({ ...choices, people: { ...choices.people, [value]: id } })
                setChoicesChanged(true)
              }}
            />
            <Matches
              title="Locations to match"
              description="Choose where each location in your file is, or skip its rows."
              matches={preview.locations}
              candidates={locations.map((each) => ({ id: each.id, label: each.archived ? `${each.name} (archived)` : each.name }))}
              choices={choices.locations}
              onChoose={(value, id) => {
                setChoices({ ...choices, locations: { ...choices.locations, [value]: id } })
                setChoicesChanged(true)
              }}
            />
            {preview.rows.some((row) => row.status === 'unmatched' && row.location === '') && (
              <Card title="Rows without a location" description="Choose where the shifts with no location were worked.">
                <Field label="Location for rows without one">
                  <Select
                    value={options.locationId ?? ''}
                    onChange={(event) => {
                      setOptions({ ...options, locationId: event.target.value || null })
                      setChoicesChanged(true)
                    }}
                  >
                    <option value="">Choose a location</option>
                    {activeLocations.map((place) => (
                      <option key={place.id} value={place.id}>
                        {place.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              </Card>
            )}
            <Card title="How times were read">
              <p className={styles.rule}>{morningRule(options.morningFrom)}</p>
              <Field label="Mornings start at" hint="Change this if your times read wrong, then check again.">
                <Select
                  value={options.morningFrom}
                  onChange={(event) => {
                    setOptions({ ...options, morningFrom: Number(event.target.value) })
                    setChoicesChanged(true)
                  }}
                >
                  {Array.from({ length: 12 }, (_, index) => index + 1).map((hour) => (
                    <option key={hour} value={hour}>
                      {hour === 12 ? '12 (everything else is afternoon)' : `${hour} o'clock`}
                    </option>
                  ))}
                </Select>
              </Field>
            </Card>
            <ToAdd rows={preview.rows} people={people} locations={locations} />
            <Problems rows={preview.rows} />
            <Flagged rows={preview.rows} people={people} />
            <RunStatus run={run} />
            {preview.rows.some((row) => row.status === 'create') && (
              <label className={styles.understood}>
                <input type="checkbox" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} />
                <span>I know which shifts staff will see straight away, which go into draft weeks, and which are past history.</span>
              </label>
            )}
            <div className={styles.actions}>
              <Button variant="secondary" onClick={() => go('map')} disabled={busy}>
                Back to columns
              </Button>
              <Button variant="secondary" onClick={() => void check()} disabled={busy}>
                Check again
              </Button>
              <ImportButton preview={preview} busy={busy} stale={choicesChanged} understood={understood} onImport={() => void importAll()} />
            </div>
          </>
        )}

        {step === 'done' && result && (
          <Card title="Import finished">
            <dl className={styles.counts}>
              <Count term="Shifts added">{result.created}</Count>
              <Count term="Already there">{result.existing}</Count>
              <Count term="Flagged to look at">{result.flagged}</Count>
              <Count term="Not imported">{result.notImported}</Count>
            </dl>
            <p className={styles.note}>The schedule marks each flagged shift. Importing the same file again adds nothing.</p>
            {preview && LANDINGS.some((where) => result.lands[where] !== landingCounts(preview.rows)[where]) && (
              <>
                <h3 className={styles.subheading}>Who sees them changed since the check</h3>
                <p className={styles.note}>A week was published or changed while you were checking, so the shifts did not all land where the check said.</p>
                <dl className={styles.counts}>
                  <Count term="Staff saw at once">{result.lands.visible}</Count>
                  <Count term="Went into draft weeks">{result.lands.draft}</Count>
                  <Count term="Past shifts added as history">{result.lands.history}</Count>
                </dl>
              </>
            )}
            <div className={styles.actions}>
              <Button variant="secondary" onClick={() => go('choose')}>
                Import another file
              </Button>
              <Button variant="primary" onClick={() => navigate('/schedule')}>
                Open the schedule
              </Button>
            </div>
          </Card>
        )}
      </div>
    </>
  )
}

function ChooseFile({ error, onFile }: { error: string | null; onFile: (file: File) => void }) {
  return (
    <Card title="Choose a CSV file" description="Save your schedule from Excel, Numbers or Google Sheets as a CSV file, one shift per row.">
      <p className={styles.note}>
        The file needs a first row of column names, then one row per shift with the date, the person, and the start and end. A location and a note are optional.
        Columns named <code>date</code>, <code>person</code>, <code>start</code>, <code>end</code>, <code>location</code> and <code>note</code> are matched for you;
        you match any others on the next step. Nothing is saved until you confirm.
      </p>
      <Field label="Schedule file" hint={`A .csv file of up to ${MAX_IMPORT_BYTES / 1_000_000} MB and ${MAX_IMPORT_ROWS.toLocaleString()} rows.`} error={error ?? undefined}>
        <Input
          type="file"
          accept=".csv,text/csv"
          className={styles.file}
          onChange={(event) => {
            const chosen = event.target.files?.[0]
            if (chosen) onFile(chosen)
            event.target.value = ''
          }}
        />
      </Field>
      <p className={styles.hint}>
        <Upload aria-hidden="true" className={styles.inlineIcon} /> The file is read on this device. Only its rows are sent, a few at a time.
      </p>
    </Card>
  )
}

function ScrollTable({ caption, children }: { caption: string; children: ReactNode }) {
  const id = useId()
  return (
    <section className={styles.tableWrap} aria-labelledby={id}>
      <table className={styles.table}>
        <caption id={id} className={styles.caption}>
          {caption}
        </caption>
        {children}
      </table>
    </section>
  )
}

function SampleTable({ file }: { file: LoadedFile }) {
  const sample = file.rows.slice(0, 3)
  const columns = columnsOf(file.header)
  return (
    <Card flush title="The first rows of your file">
      <ScrollTable caption="The first rows of your file, as written">
        <thead>
          <tr>
            <th scope="col">Row</th>
            {columns.map((column) => (
              <th key={column.key} scope="col">
                {columnName(file.header, column.index)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sample.map((row) => (
            <tr key={row.line}>
              <th scope="row">{row.line}</th>
              {columns.map((column) => (
                <td key={column.key}>{row.cells[column.index] ?? ''}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </ScrollTable>
    </Card>
  )
}

function ReadingOptions({
  options,
  onChange,
  locations,
  needsLocation,
  error,
}: {
  options: ImportOptions
  onChange: (next: ImportOptions) => void
  locations: ImportContextResponse['locations']
  needsLocation: boolean
  error: string | undefined
}) {
  return (
    <Card title="How to read dates and times">
      <div className={styles.fieldGrid}>
        <SegmentedControl
          label="Dates are written"
          options={[
            { value: 'month', label: 'Month first (3/14)' },
            { value: 'day', label: 'Day first (14/3)' },
          ]}
          value={options.dayFirst ? 'day' : 'month'}
          onChange={(value) => onChange({ ...options, dayFirst: value === 'day' })}
        />
        <Field label="Year for dates without one" hint="Only needed when dates look like 3/14 with no year.">
          <Input
            type="number"
            inputMode="numeric"
            min={1990}
            max={2100}
            value={options.year ?? ''}
            onChange={(event) => onChange({ ...options, year: event.target.value === '' ? null : Number(event.target.value) })}
          />
        </Field>
        <Field label="Mornings start at" hint={morningRule(options.morningFrom)}>
          <Select value={options.morningFrom} onChange={(event) => onChange({ ...options, morningFrom: Number(event.target.value) })}>
            {Array.from({ length: 12 }, (_, index) => index + 1).map((hour) => (
              <option key={hour} value={hour}>
                {hour === 12 ? '12 (everything else is afternoon)' : `${hour} o'clock`}
              </option>
            ))}
          </Select>
        </Field>
        {locations.length > 1 && (
          <Field label={needsLocation ? 'Location for every row' : 'Location for rows without one'} error={needsLocation ? error : undefined}>
            <Select value={options.locationId ?? ''} onChange={(event) => onChange({ ...options, locationId: event.target.value || null })}>
              <option value="">Choose a location</option>
              {locations.map((place) => (
                <option key={place.id} value={place.id}>
                  {place.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
    </Card>
  )
}

function Count({ term, children }: { term: string; children: number }) {
  return (
    <div className={styles.count}>
      <dt>{term}</dt>
      <dd data-testid={`count-${term.toLowerCase().replaceAll(' ', '-')}`}>{children.toLocaleString()}</dd>
    </div>
  )
}

const LANDINGS: readonly ImportLanding[] = ['visible', 'draft', 'history']

function landingCounts(rows: readonly ImportRowResult[]): Record<ImportLanding, number> {
  const counts = { visible: 0, draft: 0, history: 0 }
  for (const row of rows) if (row.status === 'create') counts[row.lands] += 1
  return counts
}

function Summary({ preview, calendarConnected }: { preview: Preview; calendarConnected: boolean }) {
  const count = (test: (row: ImportRowResult) => boolean) => preview.rows.filter(test).length
  const { visible, draft: drafts, history } = landingCounts(preview.rows)
  return (
    <Card title="What will happen">
      <dl className={styles.counts}>
        <Count term="Shifts to add">{count((row) => row.status === 'create')}</Count>
        <Count term="Already in Backroom">{count((row) => row.status === 'exists')}</Count>
        <Count term="Rows it cannot read">{count((row) => row.status === 'unreadable')}</Count>
        <Count term="Names or places to match">{count((row) => row.status === 'unmatched')}</Count>
        <Count term="Skipped">{count((row) => row.status === 'skipped')}</Count>
        <Count term="Flagged to look at">{count((row) => row.status === 'create' && row.conflicts.length > 0)}</Count>
      </dl>
      <h3 className={styles.subheading}>Who sees the shifts it adds</h3>
      <dl className={styles.counts}>
        <Count term="Staff see at once">{visible}</Count>
        <Count term="Into draft weeks">{drafts}</Count>
        <Count term="Past shifts as history">{history}</Count>
      </dl>
      <ul className={styles.notes}>
        <li>
          {visible === 0
            ? 'No shift lands today or later in a week that is already published, so staff see nothing new until a manager publishes.'
            : `${visible.toLocaleString()} ${visible === 1 ? 'shift lands' : 'shifts land'} today or later in weeks that are already published. Staff see ${visible === 1 ? 'it' : 'them'} as soon as the import runs${calendarConnected ? `, and ${visible === 1 ? 'it is' : 'they are'} added to Google Calendar` : ''}.`}
        </li>
        <li>
          {drafts.toLocaleString()} {drafts === 1 ? 'shift goes' : 'shifts go'} into draft weeks. Only managers see them until a manager publishes the week, and they do not
          count toward hours until then.
        </li>
        <li>
          {history.toLocaleString()} past {history === 1 ? 'shift is' : 'shifts are'} published as history, so their hours count. Past shifts never go to calendars.
        </li>
        {!calendarConnected && <li>No Google Calendar is connected, so nothing is sent to calendars.</li>}
      </ul>
    </Card>
  )
}

const HOW_LABELS: Record<ImportValueMatch['how'], string> = {
  exact: 'Matched by name',
  loose: 'Matched, ignoring case and spaces',
  email: 'Matched by email',
  chosen: 'Your choice',
  skipped: 'Skipped',
  ambiguous: 'More than one match',
  none: 'No match',
}

function Matches({
  title,
  description,
  matches,
  candidates,
  choices,
  onChoose,
}: {
  title: string
  description: string
  matches: ImportValueMatch[]
  candidates: Array<{ id: string; label: string }>
  choices: Record<string, string | null>
  onChoose: (value: string, id: string | null) => void
}) {
  if (matches.length === 0) return null
  const open = matches.filter((match) => match.how === 'none' || match.how === 'ambiguous' || Object.hasOwn(choices, match.value))
  const matched = matches.filter((match) => !open.includes(match))
  return (
    <Card title={title} description={description}>
      {open.length > 0 && (
        <div className={styles.fieldGrid}>
          {open.map((match) => (
            <Field key={match.value} label={`“${match.value}”`} hint={Object.hasOwn(choices, match.value) ? undefined : HOW_LABELS[match.how]}>
              <Select
                value={Object.hasOwn(choices, match.value) ? (choices[match.value] ?? 'skip') : ''}
                onChange={(event) => {
                  const value = event.target.value
                  if (value !== '') onChoose(match.value, value === 'skip' ? null : value)
                }}
              >
                <option value="">Choose…</option>
                {candidates.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.label}
                  </option>
                ))}
                <option value="skip">Skip these rows</option>
              </Select>
            </Field>
          ))}
        </div>
      )}
      {matched.length > 0 && (
        <p className={styles.note}>
          Matched: {matched.map((match) => `${match.value} (${HOW_LABELS[match.how].toLowerCase()})`).join(', ')}.
        </p>
      )}
    </Card>
  )
}

function Problems({ rows }: { rows: ImportRowResult[] }) {
  const problems = rows.flatMap((row) =>
    row.status === 'unreadable'
      ? [{ line: row.line, text: row.problems.join(' ') }]
      : row.status === 'skipped'
        ? [{ line: row.line, text: row.reason }]
        : row.status === 'unmatched'
          ? [{ line: row.line, text: row.person !== null ? `“${row.person}” is not matched yet.` : row.location ? `“${row.location}” is not matched yet.` : 'Choose a location for rows without one.' }]
          : [],
  )
  if (problems.length === 0) return null
  return (
    <Card flush title="Rows that will not be imported" description="Fix them in your spreadsheet and import the file again, or leave them out.">
      <ScrollTable caption="Rows that will not be imported, with the reason">
        <thead>
          <tr>
            <th scope="col">Row</th>
            <th scope="col">Why</th>
          </tr>
        </thead>
        <tbody>
          {problems.map((problem) => (
            <tr key={problem.line}>
              <th scope="row">{problem.line}</th>
              <td>{problem.text}</td>
            </tr>
          ))}
        </tbody>
      </ScrollTable>
    </Card>
  )
}

/** The first shifts to be added, so the owner can see how their times were read before anything is saved. */
function ToAdd({
  rows,
  people,
  locations,
}: {
  rows: ImportRowResult[]
  people: ImportContextResponse['people']
  locations: ImportContextResponse['locations']
}) {
  const creating = rows.flatMap((row) => (row.status === 'create' ? [row] : []))
  if (creating.length === 0) return null
  const shown = creating.slice(0, 8)
  return (
    <Card
      flush
      title="Shifts to add"
      description={creating.length > shown.length ? `The first ${shown.length} of ${creating.length.toLocaleString()}. Check the times read the way you meant.` : 'Check the times read the way you meant.'}
    >
      <ScrollTable caption="The first shifts to add, as Backroom read them">
        <thead>
          <tr>
            <th scope="col">Row</th>
            <th scope="col">Person</th>
            <th scope="col">Date</th>
            <th scope="col">Time</th>
            {locations.length > 1 && <th scope="col">Location</th>}
            <th scope="col">Week</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            <tr key={row.line} data-testid="import-shift">
              <th scope="row">{row.line}</th>
              <td>{people.find((each) => each.id === row.personId)?.name}</td>
              <td className={styles.nowrap}>{formatDate(row.date, 'dated')}</td>
              <td className={styles.nowrap}>{formatTimeRange(row.starts, row.ends)}</td>
              {locations.length > 1 && <td>{locations.find((each) => each.id === row.locationId)?.name}</td>}
              <td>{row.week === 'published' ? 'Published' : 'Draft'}</td>
            </tr>
          ))}
        </tbody>
      </ScrollTable>
    </Card>
  )
}

function Flagged({ rows, people }: { rows: ImportRowResult[]; people: ImportContextResponse['people'] }) {
  const flagged = rows.flatMap((row) => (row.status === 'create' && row.conflicts.length > 0 ? [row] : []))
  if (flagged.length === 0) return null
  const name = (id: string) => people.find((each) => each.id === id)?.name ?? 'Someone'
  return (
    <Card flush title="Flagged shifts" description="These are imported all the same, as a manager's override would be. The schedule marks each one.">
      <ScrollTable caption="Flagged shifts and what each one meets">
        <thead>
          <tr>
            <th scope="col">Row</th>
            <th scope="col">Person</th>
            <th scope="col">Date</th>
            <th scope="col">Time</th>
            <th scope="col">Flag</th>
          </tr>
        </thead>
        <tbody>
          {flagged.map((row) => (
            <tr key={row.line}>
              <th scope="row">{row.line}</th>
              <td>{name(row.personId)}</td>
              <td>{formatDate(row.date, 'dated')}</td>
              <td className={styles.nowrap}>{formatTimeRange(row.starts, row.ends)}</td>
              <td>
                <span className={styles.badges}>
                  {row.conflicts.map((kind) => (
                    <Badge key={kind} tone="warning">
                      {CONFLICT_LABELS[kind]}
                    </Badge>
                  ))}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </ScrollTable>
    </Card>
  )
}

function RunStatus({ run }: { run: Run }) {
  return (
    <output className={styles.status} aria-live="polite">
      {run.state === 'running' && (
        <>
          <progress className={styles.progress} max={run.total} value={run.done} aria-label={`${run.verb} rows`} />
          <span>
            {run.verb} rows: {run.done.toLocaleString()} of {run.total.toLocaleString()}
          </span>
        </>
      )}
      {run.state === 'failed' && <span className={styles.failed}>{run.message}</span>}
    </output>
  )
}

function ImportButton({ preview, busy, stale, understood, onImport }: { preview: Preview; busy: boolean; stale: boolean; understood: boolean; onImport: () => void }) {
  const creating = preview.rows.filter((row) => row.status === 'create').length
  const waiting = preview.rows.some((row) => row.status === 'unmatched')
  if (stale || waiting) {
    return (
      <p className={styles.waiting}>{stale ? 'Check again to see your choices applied, then import.' : 'Match or skip every name and location first.'}</p>
    )
  }
  if (creating > 0 && !understood) return <p className={styles.waiting}>Tick the box above to confirm who will see these shifts, then import.</p>
  return (
    <Button variant="primary" onClick={onImport} loading={busy}>
      {creating === 0 ? 'Nothing to import' : `Import ${creating.toLocaleString()} ${creating === 1 ? 'shift' : 'shifts'}`}
    </Button>
  )
}
