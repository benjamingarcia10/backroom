import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, UserPlus, Users } from 'lucide-react'
import type { PeopleResponse, PersonSummary } from '../../../shared/api.ts'
import { assignableRoles, canManage, ROLE_LABELS, type Role } from '../../../shared/domain.ts'
import { inviteSchema, personUpdateSchema } from '../../../shared/schemas.ts'
import { api } from '../../lib/api.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { failureMessage, useFormErrors } from '../../lib/form.ts'
import { useSheet, type SheetState } from '../../lib/useSheet.ts'
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  Field,
  FormSheet,
  Input,
  List,
  ListRow,
  PageHeader,
  Select,
  Skeleton,
  useToast,
} from '../../ui/index.ts'
import styles from './PeoplePage.module.css'

const peopleKey = ['people'] as const

const ROLE_HINTS: Record<Role, string> = {
  staff: 'Sees their own shifts, the team schedule and what is assigned to them.',
  manager: 'Builds the schedule, approves requests and invites staff.',
  owner: 'Does everything a manager does, and changes settings and roles.',
}

export default function PeoplePage() {
  const { viewer } = useSession()
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: peopleKey,
    queryFn: () => api<PeopleResponse>('/people'),
  })
  const invite = useSheet<'new'>()
  const edit = useSheet<PersonSummary>()
  const toast = useToast()
  const address = window.location.origin

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(address)
      toast({ message: 'Address copied.', tone: 'success' })
    } catch {
      toast({ message: `Copy this address: ${address}` })
    }
  }

  return (
    <>
      <PageHeader
        title="People"
        description="The team and what each person can do."
        actions={
          <Button variant="primary" icon={<UserPlus aria-hidden="true" />} onClick={() => invite.show('new')}>
            Invite
          </Button>
        }
      />
      <div className={styles.stack}>
        <Card flush>
          {isPending ? (
            <div className={styles.loading} aria-busy="true">
              <Skeleton height="2.5rem" />
              <Skeleton height="2.5rem" />
              <Skeleton height="2.5rem" />
            </div>
          ) : isError ? (
            <EmptyState title="The team could not load" action={<Button onClick={() => void refetch()}>Try again</Button>}>
              Check your connection, then try again.
            </EmptyState>
          ) : data.people.length === 0 ? (
            <EmptyState icon={<Users />} title="No one has been invited yet">
              Everyone on the team, with their role, will be listed here.
            </EmptyState>
          ) : (
            <List label="Team">
              {data.people.map((person) => {
                const editable = canManage(viewer.role, person.role)
                return (
                  <ListRow
                    key={person.id}
                    leading={
                      <span className={styles.avatar} aria-hidden="true">
                        {Array.from(person.displayName.trim())[0]?.toUpperCase()}
                      </span>
                    }
                    title={
                      <>
                        {person.displayName}
                        {person.id === viewer.personId && <span className={styles.you}> (you)</span>}
                      </>
                    }
                    detail={person.email}
                    trailing={
                      <>
                        {person.state === 'invited' && <Badge tone="warning">Invited</Badge>}
                        <Badge tone={person.role === 'staff' ? 'neutral' : 'accent'}>{ROLE_LABELS[person.role]}</Badge>
                      </>
                    }
                    onClick={editable ? () => edit.show(person) : undefined}
                  />
                )
              })}
            </List>
          )}
        </Card>

        <Card title="How people join" description="The app does not send email. Tell each person you invite to open this address and sign in with the Google account you invited.">
          <div className={styles.address}>
            <code className={styles.url}>{address}</code>
            <Button size="sm" icon={<Copy aria-hidden="true" />} onClick={() => void copyAddress()}>
              Copy address
            </Button>
          </div>
        </Card>
      </div>

      <InviteSheet key={`invite-${invite.key}`} sheet={invite} actor={viewer.role} />
      <EditSheet key={`edit-${edit.key}`} sheet={edit} actor={viewer.role} />
    </>
  )
}

function RoleField({ value, onChange, actor, error }: { value: Role; onChange: (role: Role) => void; actor: Role; error?: string }) {
  const roles = assignableRoles(actor)
  return (
    <Field label="Role" hint={ROLE_HINTS[value]} error={error}>
      <Select name="role" value={value} onChange={(event) => onChange(event.target.value as Role)} disabled={roles.length < 2}>
        {roles.map((role) => (
          <option key={role} value={role}>
            {ROLE_LABELS[role]}
          </option>
        ))}
      </Select>
    </Field>
  )
}

function InviteSheet({ sheet, actor }: { sheet: SheetState<'new'>; actor: Role }) {
  const [form, setForm] = useState({ displayName: '', email: '', role: 'staff' as Role })
  const errors = useFormErrors()
  const queryClient = useQueryClient()
  const toast = useToast()

  const save = useMutation({
    mutationFn: (body: unknown) => api('/people', { method: 'POST', body }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: peopleKey })
      toast({ message: `${form.displayName.trim()} is invited. Send them the app address to sign in.`, tone: 'success' })
      sheet.hide()
    },
    onError: (error) => {
      if (!errors.showServerErrors(error)) toast({ message: failureMessage(error), tone: 'danger' })
    },
  })

  return (
    <FormSheet
      open={sheet.open}
      onClose={sheet.hide}
      title="Invite someone"
      description="They join the first time they sign in with this Google account."
      submitLabel="Add to the team"
      busy={save.isPending}
      onSubmit={() => {
        const body = errors.check(inviteSchema, form)
        if (body) save.mutate(body)
      }}
    >
      <div ref={errors.ref} className={styles.fields}>
        <Field label="Name" error={errors.error('displayName')} required>
          <Input
            name="displayName"
            value={form.displayName}
            onChange={(event) => {
              errors.clear('displayName')
              setForm({ ...form, displayName: event.target.value })
            }}
            autoComplete="off"
            enterKeyHint="next"
            maxLength={80}
            required
            data-autofocus
          />
        </Field>
        <Field label="Google account email" error={errors.error('email')} required>
          <Input
            type="email"
            name="email"
            inputMode="email"
            value={form.email}
            onChange={(event) => {
              errors.clear('email')
              setForm({ ...form, email: event.target.value })
            }}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="done"
            required
          />
        </Field>
        <RoleField value={form.role} onChange={(role) => setForm({ ...form, role })} actor={actor} error={errors.error('role')} />
      </div>
    </FormSheet>
  )
}

function EditSheet({ sheet, actor }: { sheet: SheetState<PersonSummary>; actor: Role }) {
  const person = sheet.target
  const [form, setForm] = useState({ displayName: person?.displayName ?? '', role: person?.role ?? ('staff' as Role) })
  const [confirming, setConfirming] = useState(false)
  const errors = useFormErrors()
  const queryClient = useQueryClient()
  const toast = useToast()

  const done = async (message: string) => {
    await queryClient.invalidateQueries({ queryKey: peopleKey })
    toast({ message, tone: 'success' })
    setConfirming(false)
    sheet.hide()
  }
  const failed = (error: unknown) => {
    setConfirming(false)
    if (!errors.showServerErrors(error)) toast({ message: failureMessage(error), tone: 'danger' })
  }

  const save = useMutation({
    mutationFn: (body: unknown) => api(`/people/${person?.id}`, { method: 'PATCH', body }),
    onSuccess: () => done('Saved.'),
    onError: failed,
  })
  const remove = useMutation({
    mutationFn: () => api(`/people/${person?.id}`, { method: 'DELETE' }),
    onSuccess: () => done(`${person?.displayName} was removed and signed out.`),
    onError: failed,
  })

  return (
    <>
      <FormSheet
        open={sheet.open}
        onClose={sheet.hide}
        title={person?.displayName ?? 'Person'}
        description={person?.email}
        submitLabel="Save changes"
        busy={save.isPending}
        onSubmit={() => {
          const body = errors.check(personUpdateSchema, form)
          if (body) save.mutate(body)
        }}
        danger={
          <Button variant="ghost" className={styles.remove} onClick={() => setConfirming(true)}>
            Remove from team
          </Button>
        }
      >
        <div ref={errors.ref} className={styles.fields}>
          <Field label="Name" error={errors.error('displayName')} required>
            <Input
              name="displayName"
              value={form.displayName}
              onChange={(event) => {
                errors.clear('displayName')
                setForm({ ...form, displayName: event.target.value })
              }}
              autoComplete="off"
              maxLength={80}
              required
              data-autofocus
            />
          </Field>
          <RoleField value={form.role} onChange={(role) => setForm({ ...form, role })} actor={actor} error={errors.error('role')} />
        </div>
      </FormSheet>

      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={`Remove ${person?.displayName}?`}
        description="They are signed out everywhere at once and can no longer sign in. You can invite them again later."
        footer={
          <>
            <Button data-autofocus onClick={() => setConfirming(false)}>
              Keep on team
            </Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
              Remove
            </Button>
          </>
        }
      >
        <p>Their past shifts and records stay.</p>
        <p>Their upcoming shifts stay on the schedule until you reassign or remove them, and any time-off or trade requests of theirs should be declined.</p>
      </Dialog>
    </>
  )
}
