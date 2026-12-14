import { useQuery } from '@tanstack/react-query'
import { CircleCheck, Clock } from 'lucide-react'
import type { AnnouncementSummary, ReadersResponse } from '../../../shared/api.ts'
import { formatInstant } from '../../../shared/time.ts'
import { api } from '../../lib/api.ts'
import { useSession } from '../../lib/bootstrap.ts'
import type { SheetState } from '../../lib/useSheet.ts'
import { Button, Card, EmptyState, List, ListRow, Sheet, Skeleton } from '../../ui/index.ts'
import styles from './AnnouncementsPage.module.css'

function avatar(name: string) {
  return (
    <span className={styles.avatar} aria-hidden="true">
      {Array.from(name.trim())[0]?.toUpperCase()}
    </span>
  )
}

/** Who has read a post, with the people who have not listed first, since they are the ones to follow up with. */
export function ReadersSheet({ sheet }: { sheet: SheetState<AnnouncementSummary> }) {
  const { business } = useSession()
  const post = sheet.target
  const readers = useQuery({
    queryKey: ['announcements', 'readers', post?.id],
    queryFn: () => api<ReadersResponse>(`/announcements/${post?.id}/readers`),
    enabled: sheet.open && post !== null,
  })

  return (
    <Sheet
      open={sheet.open}
      onClose={sheet.hide}
      title="Who has read it"
      description={post?.title}
      footer={
        <Button data-autofocus onClick={sheet.hide}>
          Done
        </Button>
      }
    >
      {readers.isPending ? (
        <div className={styles.loading} aria-busy="true">
          <Skeleton height="2.5rem" />
          <Skeleton height="2.5rem" />
          <Skeleton height="2.5rem" />
        </div>
      ) : readers.isError ? (
        <EmptyState title="The list could not load" action={<Button onClick={() => void readers.refetch()}>Try again</Button>}>
          Check your connection, then try again.
        </EmptyState>
      ) : (
        <div className={styles.readerGroups}>
          <Card
            flush
            title={
              <span className={styles.groupTitle}>
                <Clock aria-hidden="true" /> Not read yet · {readers.data.unread.length}
              </span>
            }
          >
            {readers.data.unread.length === 0 ? (
              <p className={styles.allRead}>Everyone has read it.</p>
            ) : (
              <List label="Not read yet">
                {readers.data.unread.map((person) => (
                  <ListRow key={person.personId} leading={avatar(person.displayName)} title={person.displayName} />
                ))}
              </List>
            )}
          </Card>
          <Card
            flush
            title={
              <span className={styles.groupTitle}>
                <CircleCheck aria-hidden="true" /> Read · {readers.data.read.length}
              </span>
            }
          >
            <List label="Read">
              {readers.data.read.map((person) => (
                <ListRow
                  key={person.personId}
                  leading={avatar(person.displayName)}
                  title={person.displayName}
                  trailing={<time dateTime={person.at}>{formatInstant(person.at, business.timeZone)}</time>}
                />
              ))}
            </List>
          </Card>
        </div>
      )}
    </Sheet>
  )
}
