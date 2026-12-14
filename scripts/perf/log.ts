import type { LogFieldKind, LogValue } from '../../src/shared/log.ts'

const FIELDS = 10

const SAMPLE: Record<Exclude<LogFieldKind, 'times'>, LogValue> = {
  number: 1,
  text: 'A note from the probe',
  yes_no: true,
}

/**
 * Brings the demo log up to ten active fields and fills each in for the
 * signed-in person today, so a read of the log has a full card to answer.
 */
export async function tenLogFields(app: string, cookie: string): Promise<void> {
  const headers = { cookie, origin: app, 'content-type': 'application/json' }
  const listed = (await (await fetch(`${app}/api/log/fields`, { headers })).json()) as { fields: Array<{ id: string; kind: LogFieldKind; archived: boolean }> }
  const fields = listed.fields.filter((field) => !field.archived)
  for (let index = fields.length; index < FIELDS; index++) {
    const response = await fetch(`${app}/api/log/fields`, { method: 'POST', headers, body: JSON.stringify({ label: `Probe count ${index + 1}`, kind: 'number' }) })
    if (!response.ok) throw new Error(`Adding a field answered ${response.status}`)
    fields.push({ ...((await response.json()) as { field: { id: string } }).field, kind: 'number', archived: false })
  }
  const { date, places } = (await (await fetch(`${app}/api/log/today`, { headers })).json()) as { date: string; places: Array<{ locationId: string }> }
  const { locations } = (await (await fetch(`${app}/api/workplace`, { headers })).json()) as { locations: Array<{ id: string }> }
  const locationId = places[0]?.locationId ?? locations[0]?.id ?? ''
  for (const field of fields) {
    const place = { fieldId: field.id, locationId, date }
    const response =
      field.kind === 'times'
        ? await fetch(`${app}/api/log/stamps`, { method: 'POST', headers, body: JSON.stringify({ ...place, at: new Date().toISOString() }) })
        : await fetch(`${app}/api/log/entries`, { method: 'PUT', headers, body: JSON.stringify({ ...place, value: SAMPLE[field.kind] }) })
    if (!response.ok) throw new Error(`Filling in a field answered ${response.status}: ${await response.text()}`)
  }
}
