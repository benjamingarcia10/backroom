import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CircleCheck, Megaphone, Pencil, Pin, PinOff, Plus, Trash2, Users } from 'lucide-react'
import type { AnnouncementsResponse, AnnouncementSummary, UnreadAnnouncementsResponse } from '../../../shared/api.ts'
import { roleAtLeast } from '../../../shared/domain.ts'
import { formatDate, formatInstant } from '../../../shared/time.ts'
import { api } from '../../lib/api.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { cx } from '../../lib/cx.ts'
import { failureMessage } from '../../lib/form.ts'
import { unreadAnnouncements } from '../../lib/unread.ts'
import { useSheet } from '../../lib/useSheet.ts'
import { Badge, Button, Card, Dialog, EmptyState, IconButton, PageHeader, SegmentedControl, Skeleton, useToast } from '../../ui/index.ts'
import { Markdown } from '../../ui/Markdown.tsx'
import { Composer } from './Composer.tsx'
import { feedKey, refreshAnnouncements } from './queries.ts'
import { ReadersSheet } from './ReadersSheet.tsx'
import styles from './AnnouncementsPage.module.css'

type View = 'current' | 'past'

export default function AnnouncementsPage() {
  const { viewer } = useSession()
  const isManager = roleAtLeast(viewer.role, 'manager')
  const [view, setView] = useState<View>('current')
  const feed = useQuery({ queryKey: feedKey, queryFn: () => api<AnnouncementsResponse>('/announcements') })
  const composer = useSheet<AnnouncementSummary | 'new'>()
  const readers = useSheet<AnnouncementSummary>()
  const [deleting, setDeleting] = useState<AnnouncementSummary | null>(null)

  const posts = feed.data ? (view === 'current' ? feed.data.current : feed.data.past) : []
  const unreadCount = feed.data?.current.filter((post) => !post.read).length ?? 0

  return (
    <>
      <PageHeader
        title="Announcements"
        description={
          feed.data && view === 'current'
            ? unreadCount > 0
              ? `${unreadCount} new for you`
              : 'You are up to date.'
            : 'News and notices for the whole team.'
        }
        actions={
          isManager && (
            <Button variant="primary" icon={<Plus aria-hidden="true" />} onClick={() => composer.show('new')}>
              New post
            </Button>
          )
        }
      />

      {isManager && (
        <div className={styles.views}>
          <SegmentedControl
            label="Which posts"
            options={[
              { value: 'current', label: 'Current' },
              { value: 'past', label: feed.data?.past.length ? `Past (${feed.data.past.length})` : 'Past' },
            ]}
            value={view}
            onChange={setView}
          />
        </div>
      )}

      {feed.isPending ? (
        <div className={styles.feed} aria-busy="true" aria-label="Loading announcements">
          {[0, 1].map((key) => (
            <Card key={key}>
              <div className={styles.loading}>
                <Skeleton width="40%" height="1.25rem" />
                <Skeleton width="25%" height="0.875rem" />
                <Skeleton height="3.5rem" />
              </div>
            </Card>
          ))}
        </div>
      ) : feed.isError ? (
        <Card>
          <EmptyState title="Announcements could not load" action={<Button onClick={() => void feed.refetch()}>Try again</Button>}>
            Check your connection, then try again.
          </EmptyState>
        </Card>
      ) : posts.length === 0 ? (
        <Card>
          {view === 'current' ? (
            <EmptyState
              icon={<Megaphone />}
              title="Nothing posted yet"
              action={isManager && <Button onClick={() => composer.show('new')}>Write the first post</Button>}
            >
              {isManager ? 'A post reaches everyone on the team, and you see who has read it.' : 'News from your managers will be posted here.'}
            </EmptyState>
          ) : (
            <EmptyState icon={<Megaphone />} title="No past posts">
              A post moves here the day after its last day.
            </EmptyState>
          )}
        </Card>
      ) : (
        <ol className={styles.feed} aria-label={view === 'current' ? 'Current posts' : 'Past posts'}>
          {posts.map((post) => (
            <li key={post.id}>
              <Post
                post={post}
                past={view === 'past'}
                isManager={isManager}
                onEdit={() => composer.show(post)}
                onReaders={() => readers.show(post)}
                onDelete={() => setDeleting(post)}
              />
            </li>
          ))}
        </ol>
      )}

      <Composer key={`composer-${composer.key}`} sheet={composer} />
      <ReadersSheet key={`readers-${readers.key}`} sheet={readers} />
      <DeleteDialog post={deleting} onClose={() => setDeleting(null)} />
    </>
  )
}

interface PostProps {
  post: AnnouncementSummary
  past: boolean
  isManager: boolean
  onEdit: () => void
  onReaders: () => void
  onDelete: () => void
}

function Post({ post, past, isManager, onEdit, onReaders, onDelete }: PostProps) {
  const { business } = useSession()
  const queryClient = useQueryClient()
  const toast = useToast()
  const titleId = `post-${post.id}`
  const unread = !post.read && !past

  const acknowledge = useMutation({
    mutationFn: () => api(`/announcements/${post.id}/ack`, { method: 'POST' }),
    // The tap shows as done at once. The server's answer only confirms it.
    onMutate: () => {
      queryClient.setQueryData<AnnouncementsResponse>(feedKey, (feed) =>
        feed && { ...feed, current: feed.current.map((item) => (item.id === post.id ? { ...item, read: true } : item)) },
      )
      queryClient.setQueryData<UnreadAnnouncementsResponse>(unreadAnnouncements.queryKey, (cached) =>
        cached && { count: Math.max(0, cached.count - 1), posts: cached.posts.filter((item) => item.id !== post.id) },
      )
    },
    onError: (error) => toast({ message: failureMessage(error), tone: 'danger' }),
    onSettled: () => refreshAnnouncements(queryClient),
  })

  const pin = useMutation({
    mutationFn: () => api(`/announcements/${post.id}`, { method: 'PATCH', body: { pinned: !post.pinned } }),
    onSuccess: () => toast({ message: post.pinned ? 'Unpinned.' : 'Pinned to the top for everyone.', tone: 'success' }),
    onError: (error) => toast({ message: failureMessage(error), tone: 'danger' }),
    onSettled: () => refreshAnnouncements(queryClient),
  })

  return (
    <article className={cx(styles.post, unread && styles.unread)} aria-labelledby={titleId} data-testid="announcement">
      <header className={styles.postHeader}>
        {(post.pinned || unread) && (
          <div className={styles.flags}>
            {post.pinned && !past && (
              <Badge tone="accent" icon={<Pin aria-hidden="true" />}>
                Pinned
              </Badge>
            )}
            {unread && <Badge tone="info">New</Badge>}
          </div>
        )}
        <h2 id={titleId} className={styles.title}>
          {post.title}
        </h2>
        <p className={styles.meta}>
          {post.author ?? 'A former teammate'} · <time dateTime={post.postedAt}>{formatInstant(post.postedAt, business.timeZone)}</time>
          {post.expiresOn && (
            <>
              {' · '}
              {past ? 'Ended' : 'Up until'} {formatDate(post.expiresOn, 'medium')}
            </>
          )}
        </p>
      </header>

      <Markdown source={post.body} className={styles.body} />

      <footer className={styles.footer}>
        {!past &&
          (post.read ? (
            <span className={styles.done}>
              <CircleCheck aria-hidden="true" />
              Read
            </span>
          ) : (
            <Button variant="primary" icon={<Check aria-hidden="true" />} onClick={() => acknowledge.mutate()} loading={acknowledge.isPending}>
              Mark as read
            </Button>
          ))}
        {post.readers && (
          <Button variant="ghost" size="sm" className={styles.readers} icon={<Users aria-hidden="true" />} onClick={onReaders}>
            Read by {post.readers.read} of {post.readers.of}
          </Button>
        )}
        {isManager && (
          <div className={styles.manage}>
            {!past && (
              <IconButton label={post.pinned ? 'Unpin' : 'Pin to top'} size="sm" onClick={() => pin.mutate()} disabled={pin.isPending}>
                {post.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
              </IconButton>
            )}
            <IconButton label="Edit post" size="sm" onClick={onEdit}>
              <Pencil aria-hidden="true" />
            </IconButton>
            <IconButton label="Delete post" size="sm" onClick={onDelete}>
              <Trash2 aria-hidden="true" />
            </IconButton>
          </div>
        )}
      </footer>
    </article>
  )
}

function DeleteDialog({ post, onClose }: { post: AnnouncementSummary | null; onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const remove = useMutation({
    mutationFn: (id: string) => api(`/announcements/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await refreshAnnouncements(queryClient)
      toast({ message: 'Post deleted.', tone: 'success' })
      onClose()
    },
    onError: (error) => toast({ message: failureMessage(error), tone: 'danger' }),
  })
  return (
    <Dialog
      open={post !== null}
      onClose={onClose}
      title="Delete this post?"
      description={post?.title}
      footer={
        <>
          <Button data-autofocus onClick={onClose}>
            Keep post
          </Button>
          <Button variant="danger" loading={remove.isPending} onClick={() => post && remove.mutate(post.id)}>
            Delete
          </Button>
        </>
      }
    >
      <p>It disappears for everyone, along with the record of who read it.</p>
    </Dialog>
  )
}
