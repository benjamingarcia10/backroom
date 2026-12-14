import { useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ArrowDownUp, BookOpen, ChevronRight, FileText, Plus, Search, SearchX } from 'lucide-react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { roleAtLeast } from '../../../shared/domain.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { Button, Card, EmptyState, PageHeader, Skeleton } from '../../ui/index.ts'
import { contentsQuery } from './queries.ts'
import { ReorderList } from './ReorderList.tsx'
import styles from './Handbook.module.css'

const SEARCH_DELAY_MS = 200

export function Contents() {
  const { viewer } = useSession()
  const isManager = roleAtLeast(viewer.role, 'manager')
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const search = params.get('q') ?? ''
  const [typed, setTyped] = useState(search)
  const [reordering, setReordering] = useState(false)

  // The search lives in the address, so Back from a result returns to the same results.
  useEffect(() => {
    const wanted = typed.trim()
    if (wanted === search) return
    const timer = setTimeout(() => setParams(wanted ? { q: wanted } : {}, { replace: true }), SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [typed, search, setParams])

  const contents = useQuery({ ...contentsQuery(search), placeholderData: keepPreviousData })
  const pages = contents.data?.pages ?? []

  return (
    <>
      <PageHeader
        title="Handbook"
        description="How things are done here: routines, policies and where things live."
        actions={
          isManager &&
          (reordering ? (
            <Button variant="primary" onClick={() => setReordering(false)}>
              Done
            </Button>
          ) : (
            <>
              {!search && pages.length > 1 && (
                <Button icon={<ArrowDownUp aria-hidden="true" />} onClick={() => setReordering(true)}>
                  Reorder
                </Button>
              )}
              <Button variant="primary" icon={<Plus aria-hidden="true" />} onClick={() => navigate('/handbook/new')}>
                New page
              </Button>
            </>
          ))
        }
      />

      {!reordering && (
        <search className={styles.search}>
          <label className="visually-hidden" htmlFor="handbook-search">
            Search the handbook
          </label>
          <Search className={styles.searchIcon} aria-hidden="true" />
          <input
            id="handbook-search"
            type="search"
            className={styles.searchInput}
            placeholder="Search titles and text"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            enterKeyHint="search"
            autoComplete="off"
            spellCheck={false}
          />
        </search>
      )}

      <Card flush className={styles.contents}>
        {contents.isPending ? (
          <div className={styles.loading} aria-busy="true" aria-label="Loading the handbook">
            <Skeleton height="2.75rem" />
            <Skeleton height="2.75rem" />
            <Skeleton height="2.75rem" />
          </div>
        ) : contents.isError ? (
          <EmptyState title="The handbook could not load" action={<Button onClick={() => void contents.refetch()}>Try again</Button>}>
            Check your connection, then try again.
          </EmptyState>
        ) : pages.length === 0 ? (
          search ? (
            <EmptyState icon={<SearchX />} title={`No page mentions “${search}”`}>
              Try a shorter word, or a different one.
            </EmptyState>
          ) : (
            <EmptyState
              icon={<BookOpen />}
              title="The handbook is empty"
              action={isManager && <Button onClick={() => navigate('/handbook/new')}>Write the first page</Button>}
            >
              {isManager
                ? 'Write down routines and policies once, and the whole team can look them up.'
                : 'Your managers have not added any pages yet.'}
            </EmptyState>
          )
        ) : reordering ? (
          <ReorderList pages={pages} />
        ) : (
          <ol className={styles.list} aria-label={search ? `Pages that mention ${search}` : 'Pages'} aria-busy={contents.isPlaceholderData}>
            {pages.map((page, index) => (
              <li key={page.id}>
                <Link to={`/handbook/${page.id}`} viewTransition className={styles.row}>
                  <span className={styles.number} aria-hidden="true">
                    {search ? <FileText /> : index + 1}
                  </span>
                  <span className={styles.rowText}>
                    <span className={styles.rowTitle}>{page.title}</span>
                    {page.snippet && <Snippet text={page.snippet} search={search} />}
                  </span>
                  <ChevronRight className={styles.chevron} aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </>
  )
}

/** The stretch of text around a search hit, with each hit marked. */
function Snippet({ text, search }: { text: string; search: string }) {
  const lower = text.toLowerCase()
  const needle = search.toLowerCase()
  const parts: Array<{ at: number; text: string; hit: boolean }> = []
  let at = 0
  for (let found = needle ? lower.indexOf(needle) : -1; found >= 0; found = lower.indexOf(needle, at)) {
    if (found > at) parts.push({ at, text: text.slice(at, found), hit: false })
    parts.push({ at: found, text: text.slice(found, found + needle.length), hit: true })
    at = found + needle.length
  }
  if (at < text.length) parts.push({ at, text: text.slice(at), hit: false })
  return (
    <span className={styles.snippet}>
      {parts.map((part) => (part.hit ? <mark key={part.at}>{part.text}</mark> : part.text))}
    </span>
  )
}
