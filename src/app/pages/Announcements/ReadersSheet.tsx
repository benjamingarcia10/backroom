import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleCheck, Clock } from 'lucide-react'
import type { AnnouncementsResponse, AnnouncementSummary, ReadersResponse } from '../../../shared/api.ts'
import { formatInstant } from '../../../shared/time.ts'
import { api } from '../../lib/api.ts'
import { useSession } from '../../lib/bootstrap.ts'
import type { SheetState } from '../../lib/useSheet.ts'
import { feedKey } from './queries.ts'
import { Button, Card, EmptyState, List, ListRow, Sheet, Skeleton } from '../../ui/index.ts'
import styles from './AnnouncementsPage.module.css'

/** The feed with one post's count taken from a readers list, so the count beside the post and the list agree. */
function withReaders(feed: AnnouncementsResponse, id: string, list: ReadersResponse): AnnouncementsResponse {
  const readers = { read: list.read.length, of: list.read.length + list.unread.length }
  const update = (post: AnnouncementSummary) => (post.id === id && post.readers ? { ...post, readers } : post)
  return { current: feed.current.map(update), past: feed.past.map(update) }
}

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
  const queryClient = useQueryClient()
  const post = sheet.target
  const readers = useQuery({
    queryKey: ['announcements', 'readers', post?.id],
    queryFn: async () => {
      const id = post?.id ?? ''
      const list = await api<ReadersResponse>(`/announcements/${id}/readers`)
      queryClient.setQueryData<AnnouncementsResponse>(feedKey, (feed) => feed && withReaders(feed, id, list))
      return list
    },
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
