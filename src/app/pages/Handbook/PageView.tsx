import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, FileQuestion, List, Pencil } from 'lucide-react'
import { Link, useNavigate, useParams } from 'react-router'
import { roleAtLeast } from '../../../shared/domain.ts'
import { formatInstant } from '../../../shared/time.ts'
import { ApiRequestError } from '../../lib/api.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { cx } from '../../lib/cx.ts'
import { renderMarkdown, type Heading } from '../../lib/markdown.ts'
import { Button, Card, EmptyState, PageHeader, Skeleton } from '../../ui/index.ts'
import { Prose } from '../../ui/Markdown.tsx'
import { pageQuery } from './queries.ts'
import styles from './Handbook.module.css'

/** A page with this many sections or more gets a contents list of its own. */
const CONTENTS_FROM = 3

export function PageView() {
  const { id = '' } = useParams()
  const { viewer, business } = useSession()
  const navigate = useNavigate()
  const page = useQuery(pageQuery(id))
  const rendered = useMemo(() => (page.data ? renderMarkdown(page.data.body) : null), [page.data])
  const headings = rendered?.headings ?? []
  const withContents = headings.length >= CONTENTS_FROM
  const current = useCurrentSection(withContents ? headings : [])

  if (page.isPending) {
    return (
      <>
        <BackLink />
        <div className={styles.pageLoading} aria-busy="true" aria-label="Loading the page">
          <Skeleton width="55%" height="2rem" />
          <Skeleton width="30%" height="1rem" />
          <Skeleton height="1rem" />
          <Skeleton height="1rem" />
          <Skeleton width="80%" height="1rem" />
        </div>
      </>
    )
  }

  if (page.isError) {
    const missing = page.error instanceof ApiRequestError && page.error.status === 404
    return (
      <>
        <BackLink />
        <Card>
          {missing ? (
            <EmptyState
              icon={<FileQuestion />}
              title="This page is no longer in the handbook"
              action={<Button onClick={() => navigate('/handbook')}>See all pages</Button>}
            >
              It may have been deleted or merged into another page.
            </EmptyState>
          ) : (
            <EmptyState title="The page could not load" action={<Button onClick={() => void page.refetch()}>Try again</Button>}>
              Check your connection, then try again.
            </EmptyState>
          )}
        </Card>
      </>
    )
  }

  const updated = `Updated ${formatInstant(page.data.updatedAt, business.timeZone)}${page.data.updatedBy ? ` by ${page.data.updatedBy}` : ''}`

  return (
    <>
      <BackLink />
      <PageHeader
        title={page.data.title}
        description={updated}
        actions={
          roleAtLeast(viewer.role, 'manager') && (
            <Button icon={<Pencil aria-hidden="true" />} onClick={() => navigate(`/handbook/${id}/edit`)}>
              Edit
            </Button>
          )
        }
      />
      <div className={cx(styles.reader, withContents && styles.withContents)}>
        {withContents && (
          <details className={styles.inlineContents}>
            <summary>
              <List aria-hidden="true" />
              On this page
              <span className={styles.sectionCount}>{headings.length} sections</span>
            </summary>
            <OnThisPage headings={headings} current={null} label="On this page" />
          </details>
        )}
        <article className={styles.article} aria-label={page.data.title}>
          {page.data.body.trim() ? (
            <Prose size="reading">{rendered?.content}</Prose>
          ) : (
            <p className={styles.blank}>This page has no text yet.</p>
          )}
        </article>
        {withContents && (
          <aside className={styles.sideContents}>
            <h2 className={styles.sideContentsTitle}>On this page</h2>
            <OnThisPage headings={headings} current={current} label="Sections" />
          </aside>
        )}
      </div>
    </>
  )
}

function BackLink() {
  return (
    <Link to="/handbook" viewTransition className={styles.back}>
      <ChevronLeft aria-hidden="true" />
      Handbook
    </Link>
  )
}

function OnThisPage({ headings, current, label }: { headings: Heading[]; current: string | null; label: string }) {
  return (
    <nav aria-label={label}>
      <ol className={styles.toc}>
        {headings.map((heading) => (
          <li key={heading.id} className={cx(heading.depth === 3 && styles.tocSub)}>
            <a
              href={`#${heading.id}`}
              className={styles.tocLink}
              aria-current={current === heading.id ? 'location' : undefined}
              onClick={(event) => {
                // The heading takes focus too, so keyboard and screen reader users carry on from there.
                const target = document.getElementById(heading.id)
                if (!target) return
                event.preventDefault()
                target.setAttribute('tabindex', '-1')
                target.focus({ preventScroll: true })
                target.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
                history.replaceState(history.state, '', `#${heading.id}`)
              }}
            >
              {heading.text}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  )
}

/** The section being read: the last heading that has scrolled past the top third of the screen. */
function useCurrentSection(headings: Heading[]): string | null {
  const [current, setCurrent] = useState<string | null>(null)
  const ids = headings.map((heading) => heading.id).join(' ')
  useEffect(() => {
    if (!ids) return
    const elements = ids.split(' ').flatMap((id) => document.getElementById(id) ?? [])
    const visible = new Set<string>()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.add(entry.target.id)
          else visible.delete(entry.target.id)
        }
        const first = elements.find((element) => visible.has(element.id))
        if (first) setCurrent(first.id)
      },
      { rootMargin: '0px 0px -66% 0px' },
    )
    for (const element of elements) observer.observe(element)
    return () => observer.disconnect()
  }, [ids])
  return current
}
