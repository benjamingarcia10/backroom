import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, Trash2 } from 'lucide-react'
import { Link, useBlocker, useNavigate, useParams } from 'react-router'
import type { HandbookPageResponse } from '../../../shared/api.ts'
import { roleAtLeast } from '../../../shared/domain.ts'
import { handbookPageSchema } from '../../../shared/schemas.ts'
import { api, ApiRequestError } from '../../lib/api.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { failureMessage, useFormErrors } from '../../lib/form.ts'
import { Button, Card, Dialog, EmptyState, Field, Input, PageHeader, Skeleton, useToast } from '../../ui/index.ts'
import { MarkdownEditor } from '../../ui/MarkdownEditor.tsx'
import NotFoundPage from '../NotFoundPage.tsx'
import { pageQuery, refreshHandbook } from './queries.ts'
import styles from './Handbook.module.css'

/** Edits a page in place at /handbook/:id/edit, or writes a new one at /handbook/new. */
export function Editor() {
  const { id } = useParams()
  const { viewer } = useSession()
  const page = useQuery({ ...pageQuery(id ?? ''), enabled: Boolean(id) })

  if (!roleAtLeast(viewer.role, 'manager')) return <NotFoundPage />
  if (!id) return <EditorForm page={null} />
  if (page.isPending) {
    return (
      <div className={styles.pageLoading} aria-busy="true" aria-label="Loading the page">
        <Skeleton width="40%" height="2rem" />
        <Skeleton height="2.5rem" />
        <Skeleton height="16rem" />
      </div>
    )
  }
  if (page.isError) {
    return (
      <Card>
        <EmptyState title="The page could not load" action={<Button onClick={() => void page.refetch()}>Try again</Button>}>
          {failureMessage(page.error)}
        </EmptyState>
      </Card>
    )
  }
  return <EditorForm key={page.data.id} page={page.data} />
}

function EditorForm({ page }: { page: HandbookPageResponse | null }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const toast = useToast()
  const errors = useFormErrors()
  // The version this editor started from. The page query refetches in the background, for
  // example when the window regains focus, so its live data must never stand in for this:
  // a save would then carry the newer revision and overwrite someone else's text unchecked.
  const [base, setBase] = useState(() => ({ title: page?.title ?? '', body: page?.body ?? '', revision: page?.revision }))
  const [form, setForm] = useState({ title: base.title, body: base.body })
  /** The newer version someone else saved, once a save of ours has been refused because of it. */
  const [conflict, setConflict] = useState<HandbookPageResponse | null>(null)
  const [deleting, setDeleting] = useState(false)
  const notice = useRef<HTMLDivElement>(null)
  // The save may have been pressed at the foot of a long page, so the notice comes into view once.
  useEffect(() => {
    if (conflict) notice.current?.scrollIntoView({ block: 'nearest' })
  }, [conflict])
  // Set just before the editor navigates away by itself, after a save or a delete.
  const leaving = useRef(false)
  const dirty = form.title !== base.title || form.body !== base.body
  const back = page ? `/handbook/${page.id}` : '/handbook'

  const save = useMutation({
    mutationFn: (body: unknown) =>
      page
        ? api<{ id: string }>(`/handbook/${page.id}`, { method: 'PUT', body })
        : api<{ id: string }>('/handbook', { method: 'POST', body }),
    onSuccess: async ({ id }) => {
      leaving.current = true
      await refreshHandbook(queryClient)
      toast({ message: page ? 'Page saved. Everyone sees the new text.' : 'Page added to the handbook.', tone: 'success' })
      navigate(`/handbook/${id}`, { replace: true })
    },
    onError: async (error) => {
      if (page && error instanceof ApiRequestError && error.code === 'edited_elsewhere') {
        setConflict(await queryClient.fetchQuery({ ...pageQuery(page.id), staleTime: 0 }))
        return
      }
      if (!errors.showServerErrors(error)) toast({ message: failureMessage(error), tone: 'danger' })
    },
  })

  const remove = useMutation({
    mutationFn: () => api(`/handbook/${page?.id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      leaving.current = true
      await refreshHandbook(queryClient)
      toast({ message: 'Page deleted.', tone: 'success' })
      navigate('/handbook', { replace: true })
    },
    onError: (error) => {
      setDeleting(false)
      toast({ message: failureMessage(error), tone: 'danger' })
    },
  })

  // Unsaved text is asked about before any way out: a link, Back, or closing the tab.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => dirty && !leaving.current && currentLocation.pathname !== nextLocation.pathname,
  )
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  function submit(expectedRevision = base.revision) {
    const body = errors.check(handbookPageSchema, { ...form, expectedRevision })
    if (body) save.mutate(body)
  }

  function saveOverTheirs(theirs: HandbookPageResponse) {
    setConflict(null)
    setBase((current) => ({ ...current, revision: theirs.revision }))
    submit(theirs.revision)
  }

  function loadTheirs(theirs: HandbookPageResponse) {
    setConflict(null)
    setBase({ title: theirs.title, body: theirs.body, revision: theirs.revision })
    setForm({ title: theirs.title, body: theirs.body })
  }

  return (
    <>
      <Link to={back} viewTransition className={styles.back}>
        <ChevronLeft aria-hidden="true" />
        {page ? page.title : 'Handbook'}
      </Link>
      <PageHeader
        title={page ? 'Edit page' : 'New page'}
        description={page ? 'Changes reach everyone as soon as you save.' : 'It is added at the end of the handbook.'}
        actions={
          <>
            <Button onClick={() => navigate(back)}>Cancel</Button>
            <Button variant="primary" loading={save.isPending} onClick={() => submit()}>
              {page ? 'Save page' : 'Add page'}
            </Button>
          </>
        }
      />
      {conflict && (
        <div role="alert" className={styles.conflict} ref={notice}>
          <p>
            <strong>{conflict.updatedBy ?? 'Someone else'} saved this page while you were editing.</strong> Your text is still
            here and nothing of yours was lost. Save yours over theirs, or start again from their version.
          </p>
          <div className={styles.conflictActions}>
            <Button variant="primary" onClick={() => saveOverTheirs(conflict)} loading={save.isPending}>
              Save mine over theirs
            </Button>
            <Button onClick={() => loadTheirs(conflict)}>Discard mine, load theirs</Button>
            <Button variant="ghost" onClick={() => window.open(`/handbook/${conflict.id}`, '_blank', 'noopener')}>
              See their version
            </Button>
          </div>
        </div>
      )}
      <form
        ref={errors.ref}
        className={styles.editor}
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <Field label="Title" error={errors.error('title')} required>
          <Input
            name="title"
            value={form.title}
            onChange={(event) => {
              errors.clear('title')
              setForm({ ...form, title: event.target.value })
            }}
            maxLength={120}
            autoComplete="off"
            enterKeyHint="next"
          />
        </Field>
        <MarkdownEditor
          label="Text"
          name="body"
          value={form.body}
          onChange={(body) => {
            errors.clear('body')
            setForm({ ...form, body })
          }}
          error={errors.error('body')}
          hint="Headings become the page's own contents list. Use the buttons for bold, lists and links."
          layout="split"
          previewSize="reading"
          rows={18}
        />
        <div className={styles.editorFooter}>
          {page && (
            <Button variant="ghost" className={styles.danger} icon={<Trash2 aria-hidden="true" />} onClick={() => setDeleting(true)}>
              Delete page
            </Button>
          )}
          <Button type="submit" variant="primary" loading={save.isPending} className={styles.saveBottom}>
            {page ? 'Save page' : 'Add page'}
          </Button>
        </div>
      </form>

      <Dialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title={`Delete “${page?.title}”?`}
        description="It disappears from the handbook for everyone. This cannot be undone."
        footer={
          <>
            <Button data-autofocus onClick={() => setDeleting(false)}>
              Keep page
            </Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
              Delete
            </Button>
          </>
        }
      >
        <p>Copy anything you want to keep into another page first.</p>
      </Dialog>

      <Dialog
        open={blocker.state === 'blocked'}
        onClose={() => blocker.reset?.()}
        title="Leave without saving?"
        description="Your changes to this page will be lost."
        footer={
          <>
            <Button data-autofocus onClick={() => blocker.reset?.()}>
              Keep editing
            </Button>
            <Button variant="danger" onClick={() => blocker.proceed?.()}>
              Discard changes
            </Button>
          </>
        }
      >
        <p>Save first if you want to keep them.</p>
      </Dialog>
    </>
  )
}
