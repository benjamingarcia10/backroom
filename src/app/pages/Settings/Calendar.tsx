import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleAlert, CircleCheck, Clock, TriangleAlert } from 'lucide-react'
import type { CalendarConnectResult, CalendarConnectStart, CalendarPersonStatus, CalendarProblem, CalendarStatusResponse } from '../../../shared/api.ts'
import { api } from '../../lib/api.ts'
import { failureMessage } from '../../lib/form.ts'
import { Badge, Button, Card, Dialog, List, ListRow, Skeleton, useToast } from '../../ui/index.ts'
import styles from './Calendar.module.css'

const calendarKey = ['calendar'] as const

/** What the owner reads after coming back from Google. */
const RESULTS: Record<CalendarConnectResult, { message: string; tone: 'success' | 'danger' }> = {
  connected: { message: 'Google Calendar is connected. Calendars appear within a few minutes.', tone: 'success' },
  cancelled: { message: 'Google Calendar was not connected, because the Google page was closed or cancelled.', tone: 'danger' },
  expired: { message: 'That connection attempt ran out. Press Connect again.', tone: 'danger' },
  google: { message: 'Google did not finish the connection. Try again in a minute.', tone: 'danger' },
  no_refresh: { message: 'Google did not grant lasting access. Press Connect again and allow every permission.', tone: 'danger' },
  scopes: { message: 'Both calendar permissions are needed. Press Connect again and leave both ticked.', tone: 'danger' },
}

/** What stopped, and what the owner can do about it. */
const STOPPED: Record<CalendarProblem, (person: CalendarPersonStatus) => string> = {
  address_refused: (person) => `Google would not share with ${person.email}. Check it is a Google account, then press Resync.`,
  google_forbidden: () => 'Google refused the connected account access. Disconnect, connect again with both permissions ticked, then press Resync.',
  event_conflict: () => 'Google would not take a shift’s event. Press Resync. If it stays, delete that shift and add it again.',
  calendar_missing: () => 'Google could not find this person’s calendar. Press Resync to make it again.',
  google_unavailable: () => 'Google did not answer after many tries. Press Resync to try again.',
  google_rejected: () => 'Google kept refusing a change. Press Resync to try again.',
}

/** What is happening while the app still retries by itself. */
const RETRYING: Partial<Record<CalendarProblem, string>> = {
  google_unavailable: 'Google did not answer. The app tries again by itself.',
  google_forbidden: 'Google refused access. The app tries a few more times.',
  calendar_missing: 'Their calendar is being made. Their shifts follow.',
  google_rejected: 'Google refused a change. The app tries again by itself.',
  event_conflict: 'Google refused a shift’s event. The app tries again by itself.',
}

function reasonFor(person: CalendarPersonStatus): string {
  if (person.state === 'failed' && person.problem) return STOPPED[person.problem](person)
  if (person.problem && RETRYING[person.problem]) return RETRYING[person.problem] ?? ''
  if (person.state === 'waiting') return 'Changes are on their way to Google.'
  return person.email
}

function StateBadge({ person }: { person: CalendarPersonStatus }) {
  if (person.state === 'linked') {
    return (
      <Badge tone="success" icon={<CircleCheck aria-hidden="true" />}>
        Linked
      </Badge>
    )
  }
  if (person.state === 'failed') {
    return (
      <Badge tone="danger" icon={<CircleAlert aria-hidden="true" />}>
        Needs attention
      </Badge>
    )
  }
  return (
    <Badge tone="neutral" icon={<Clock aria-hidden="true" />}>
      Waiting
    </Badge>
  )
}

/**
 * The Google Calendar part of Settings: connect the business's account, then see each person's calendar.
 * With sync switched off it shows only a connected account, so the owner can still disconnect it.
 */
export function CalendarCard({ sync }: { sync: boolean }) {
  const toast = useToast()
  const client = useQueryClient()
  const [params, setParams] = useSearchParams()
  const [confirming, setConfirming] = useState(false)
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: calendarKey,
    queryFn: () => api<CalendarStatusResponse>('/calendar'),
    // Keep the states fresh while changes are still on their way.
    refetchInterval: (query) => ((query.state.data?.pending ?? 0) > 0 ? 15_000 : false),
  })

  const result = params.get('calendar') as CalendarConnectResult | null
  useEffect(() => {
    if (!result || !(result in RESULTS)) return
    toast(RESULTS[result])
    setParams(
      (current) => {
        current.delete('calendar')
        return current
      },
      { replace: true },
    )
  }, [result, setParams, toast])

  const connect = useMutation({
    mutationFn: () => api<CalendarConnectStart>('/calendar/connect', { method: 'POST' }),
    onSuccess: ({ url }) => window.location.assign(url),
    onError: (error) => toast({ message: failureMessage(error), tone: 'danger' }),
  })
  const resync = useMutation({
    mutationFn: () => api('/calendar/resync', { method: 'POST' }),
    onSuccess: () => {
      toast({ message: 'Every calendar is being rebuilt. It can take a few minutes.', tone: 'success' })
      void client.invalidateQueries({ queryKey: calendarKey })
    },
    onError: (error) => toast({ message: failureMessage(error), tone: 'danger' }),
  })
  const clearLeftBehind = useMutation({
    mutationFn: () => api('/calendar/left-behind/clear', { method: 'POST' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: calendarKey }),
    onError: (error) => toast({ message: failureMessage(error), tone: 'danger' }),
  })
  const disconnect = useMutation({
    mutationFn: () => api('/calendar/disconnect', { method: 'POST' }),
    onSuccess: () => {
      setConfirming(false)
      toast({ message: 'Google Calendar is disconnected.', tone: 'success' })
      void client.invalidateQueries({ queryKey: calendarKey })
    },
    onError: (error) => toast({ message: failureMessage(error), tone: 'danger' }),
  })

  const connection = data?.connection ?? null

  const confirmDisconnect = (
    <Dialog
      open={confirming}
      onClose={() => setConfirming(false)}
      title="Disconnect Google Calendar?"
      description="Calendars stop updating, and the app gives its access back to Google."
      footer={
        <>
          <Button data-autofocus onClick={() => setConfirming(false)}>
            Keep connected
          </Button>
          <Button variant="danger" loading={disconnect.isPending} onClick={() => disconnect.mutate()}>
            Disconnect
          </Button>
        </>
      }
    >
      <p>The calendars stay in the Google account and stay shared. Delete them in Google Calendar if nobody should see them.</p>
    </Dialog>
  )

  if (!sync) {
    if (!connection) return null
    return (
      <Card
        id="calendar"
        title="Google Calendar"
        description={`Calendar sync is off, but ${connection.email} is still connected.`}
        actions={
          <Button variant="ghost" onClick={() => setConfirming(true)}>
            Disconnect
          </Button>
        }
      >
        {confirmDisconnect}
      </Card>
    )
  }

  const description = connection
    ? `Each person gets a read-only Google calendar with their published shifts. Managed by ${connection.email}.`
    : 'Give each person a read-only Google calendar with their published shifts, kept up to date by the schedule.'

  return (
    <Card id="calendar" title="Google Calendar" description={description} flush className={styles.card}>
      {isPending ? (
        <div className={styles.body} aria-busy="true">
          <Skeleton height="3rem" />
        </div>
      ) : isError ? (
        <div className={styles.body}>
          <p>The calendar status could not load.</p>
          <Button onClick={() => void refetch()}>Try again</Button>
        </div>
      ) : !connection ? (
        <div className={styles.body}>
          <p className={styles.note}>
            Connect the business’s Google account. It owns the calendars and shares each one with that person’s email. Draft weeks never
            appear.
          </p>
          <div className={styles.actions}>
            <Button variant="primary" loading={connect.isPending} onClick={() => connect.mutate()}>
              Connect Google account
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className={styles.body}>
            {connection.state === 'reconnect' && (
              <p className={styles.warning}>
                <TriangleAlert aria-hidden="true" />
                <span>Google stopped accepting the app’s access, so calendars are not updating. Reconnect to send the waiting changes.</span>
              </p>
            )}
            {connection.leftBehind.length > 0 && (
              <div className={styles.notice}>
                <p className={styles.warning}>
                  <TriangleAlert aria-hidden="true" />
                  <span>
                    The staff calendars made by {connection.leftBehind.join(' and ')} were left in that Google account, still shared and no longer
                    updated. Sign in to Google Calendar as that account and delete each one under My calendars, Settings and sharing.
                  </span>
                </p>
                <div className={styles.actions}>
                  <Button loading={clearLeftBehind.isPending} onClick={() => clearLeftBehind.mutate()}>
                    I deleted them
                  </Button>
                </div>
              </div>
            )}
            {data.failed > 0 && (
              <p className={styles.warning}>
                <TriangleAlert aria-hidden="true" />
                <span>
                  {data.failed === 1 ? '1 change' : `${data.failed} changes`} could not reach Google after many tries. Press Resync every calendar to try
                  again.
                </span>
              </p>
            )}
            <p className={styles.note} aria-live="polite">
              {data.pending === 0 ? 'Every calendar is up to date.' : `${data.pending} ${data.pending === 1 ? 'change is' : 'changes are'} waiting to reach Google.`}
            </p>
            <div className={styles.actions}>
              {connection.state === 'reconnect' ? (
                <Button variant="primary" loading={connect.isPending} onClick={() => connect.mutate()}>
                  Reconnect Google account
                </Button>
              ) : null}
              <Button loading={resync.isPending} onClick={() => resync.mutate()}>
                Resync every calendar
              </Button>
              <Button variant="ghost" onClick={() => setConfirming(true)}>
                Disconnect
              </Button>
            </div>
          </div>
          <List label="Calendars by person">
            {data.people.map((person) => (
              <ListRow key={person.id} title={person.displayName} detail={reasonFor(person)} trailing={<StateBadge person={person} />} />
            ))}
          </List>
        </>
      )}

      {confirmDisconnect}
    </Card>
  )
}
