import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Tablet } from 'lucide-react'
import type { DevicesResponse, DeviceView } from '../../../shared/api.ts'
import { deviceSchema, type DeviceInput } from '../../../shared/schemas.ts'
import { formatInstant } from '../../../shared/time.ts'
import { api } from '../../lib/api.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { failureMessage, useFormErrors } from '../../lib/form.ts'
import { useSheet } from '../../lib/useSheet.ts'
import { Button, Card, Dialog, EmptyState, Field, FormSheet, Input, List, ListRow, PageHeader, Select, Skeleton, useToast } from '../../ui/index.ts'
import { useWorkplace } from '../Schedule/data.ts'

const devicesKey = ['devices'] as const

/**
 * The shop's shared devices: enrol the browser in hand as one, and remove
 * any of them. Managers and owners only; the Worker holds the same line.
 */
export default function DevicesPage() {
  const { business } = useSession()
  const devices = useQuery({ queryKey: devicesKey, queryFn: () => api<DevicesResponse>('/devices') })
  const enrol = useSheet<true>()
  const [removing, setRemoving] = useState<DeviceView | null>(null)

  return (
    <>
      <PageHeader
        title="Devices"
        description="Tablets and phones the shop shares. They stay signed in, and each person puts their name on what they do with their own PIN."
        actions={
          <Button variant="primary" icon={<Tablet aria-hidden="true" />} onClick={() => enrol.show(true)}>
            Use this browser
          </Button>
        }
      />
      <Card flush title="Shared devices" description="A shared device sees Today, the schedule and the handbook for its location, and nothing else.">
        {devices.isPending ? (
          <div aria-busy="true">
            <Skeleton height="3.5rem" />
          </div>
        ) : devices.isError ? (
          <EmptyState title="The devices could not load" action={<Button onClick={() => void devices.refetch()}>Try again</Button>}>
            Check your connection, then try again.
          </EmptyState>
        ) : devices.data.devices.length === 0 ? (
          <EmptyState icon={<Tablet />} title="No shared devices yet">
            Open the app on the shop’s tablet, sign in as yourself, and choose Use this browser here.
          </EmptyState>
        ) : (
          <List label="Shared devices">
            {devices.data.devices.map((device) => (
              <ListRow
                key={device.id}
                title={device.name}
                detail={[
                  device.locationName,
                  `added ${formatInstant(device.createdAt, business.timeZone)}${device.enrolledBy ? ` by ${device.enrolledBy}` : ''}`,
                ].join(' · ')}
                trailing={
                  <Button size="sm" variant="danger" onClick={() => setRemoving(device)} aria-label={`Remove ${device.name}`}>
                    Remove
                  </Button>
                }
              />
            ))}
          </List>
        )}
      </Card>
      <EnrolForm key={enrol.key} open={enrol.open} onClose={enrol.hide} />
      <RemoveDialog device={removing} onClose={() => setRemoving(null)} />
    </>
  )
}

function EnrolForm({ open, onClose }: { open: boolean; onClose: () => void }) {
  const workplace = useWorkplace()
  const locations = workplace.data?.locations ?? []
  const [form, setForm] = useState<DeviceInput>({ name: '', locationId: '' })
  const errors = useFormErrors()
  const toast = useToast()
  const save = useMutation({ mutationFn: (input: DeviceInput) => api<DeviceView>('/devices', { method: 'POST', body: input }) })
  const value = { ...form, locationId: form.locationId || (locations.length === 1 ? (locations[0]?.id ?? '') : '') }

  const submit = () => {
    const parsed = errors.check(deviceSchema, value)
    if (!parsed) return
    save.mutateAsync(parsed).then(
      // A full load starts the app afresh as the device, with nothing cached from the manager.
      () => window.location.assign('/'),
      (error: unknown) => {
        if (!errors.showServerErrors(error)) toast({ message: failureMessage(error), tone: 'danger' })
      },
    )
  }

  return (
    <FormSheet
      open={open}
      onClose={onClose}
      title="Use this browser as a shared device"
      description="You are signed out here, and this browser stays signed in as the shop’s device for one location until a manager removes it."
      submitLabel="Make it a shared device"
      onSubmit={submit}
      busy={save.isPending}
    >
      <div ref={errors.ref}>
        <Field label="Name" hint="So you can tell devices apart, such as Front counter tablet." error={errors.error('name')} required>
          <Input
            name="name"
            value={form.name}
            autoComplete="off"
            enterKeyHint="next"
            maxLength={60}
            onChange={(event) => {
              setForm({ ...form, name: event.target.value })
              errors.clear('name')
            }}
            data-autofocus=""
          />
        </Field>
        <Field label="Location" error={errors.error('locationId')} required>
          <Select
            name="locationId"
            value={value.locationId}
            onChange={(event) => {
              setForm({ ...form, locationId: event.target.value })
              errors.clear('locationId')
            }}
          >
            <option value="" disabled>
              Choose a location
            </option>
            {locations.map((place) => (
              <option key={place.id} value={place.id}>
                {place.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </FormSheet>
  )
}

function RemoveDialog({ device, onClose }: { device: DeviceView | null; onClose: () => void }) {
  const client = useQueryClient()
  const toast = useToast()
  const remove = useMutation({
    mutationFn: (id: string) => api(`/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => client.invalidateQueries({ queryKey: devicesKey }),
  })

  return (
    <Dialog
      open={device !== null}
      onClose={onClose}
      title={`Remove ${device?.name ?? 'this device'}?`}
      description="It is signed out the next time anyone uses it. To use it again, a manager signs in on it and makes it a shared device again."
      footer={
        <>
          <Button onClick={onClose} data-autofocus="">
            Keep it
          </Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() => {
              if (!device) return
              remove.mutateAsync(device.id).then(
                () => {
                  toast({ message: `${device.name} removed.`, tone: 'success' })
                  onClose()
                },
                (error: unknown) => toast({ message: failureMessage(error), tone: 'danger' }),
              )
            }}
          >
            Remove device
          </Button>
        </>
      }
    >
      {null}
    </Dialog>
  )
}
