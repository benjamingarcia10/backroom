import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Megaphone, Pin } from 'lucide-react'
import { Link } from 'react-router'
import { formatInstant } from '../../../shared/time.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { unreadAnnouncements } from '../../lib/unread.ts'
import { Button, Card, EmptyState, Skeleton } from '../../ui/index.ts'
import styles from './UnreadCard.module.css'

/** The Today page's card: the posts this person has not read yet. */
export function UnreadCard() {
  const { business } = useSession()
  const unread = useQuery({ ...unreadAnnouncements, staleTime: 30_000 })

  return (
    <Card title="Announcements" flush className={styles.card}>
      {unread.isPending ? (
        <div className={styles.loading} aria-busy="true">
          <Skeleton height="2.5rem" />
        </div>
      ) : unread.isError ? (
        <EmptyState title="Announcements could not load" action={<Button onClick={() => void unread.refetch()}>Try again</Button>} />
      ) : unread.data.count === 0 ? (
        <EmptyState icon={<Megaphone />} title="Nothing new">
          You have read every announcement.
        </EmptyState>
      ) : (
        <>
          <ul className={styles.unreadList} aria-label="Unread announcements">
            {unread.data.posts.map((post) => (
              <li key={post.id}>
                <Link to="/announcements" viewTransition className={styles.unreadRow}>
                  {post.pinned ? <Pin className={styles.unreadIcon} aria-label="Pinned" /> : <Megaphone className={styles.unreadIcon} aria-hidden="true" />}
                  <span className={styles.unreadText}>
                    <span className={styles.unreadTitle}>{post.title}</span>
                    <time className={styles.unreadWhen} dateTime={post.postedAt}>
                      {formatInstant(post.postedAt, business.timeZone)}
                    </time>
                  </span>
                  <ChevronRight className={styles.chevron} aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
          {unread.data.count > unread.data.posts.length && (
            <Link to="/announcements" className={styles.unreadFooter}>
              {unread.data.count - unread.data.posts.length} more unread
            </Link>
          )}
        </>
      )}
    </Card>
  )
}
