import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { AnnouncementSummary } from '../../../shared/api.ts'
import { announcementSchema, type AnnouncementDraft } from '../../../shared/schemas.ts'
import { formatDate, todayIn } from '../../../shared/time.ts'
import { api } from '../../lib/api.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { failureMessage, useFormErrors } from '../../lib/form.ts'
import type { SheetState } from '../../lib/useSheet.ts'
import { Field, FormSheet, Input, Switch, useToast } from '../../ui/index.ts'
import { MarkdownEditor } from '../../ui/MarkdownEditor.tsx'
import { refreshAnnouncements } from './queries.ts'
import styles from './AnnouncementsPage.module.css'

/** Writes a new post, or edits one. */
export function Composer({ sheet }: { sheet: SheetState<AnnouncementSummary | 'new'> }) {
  const { business } = useSession()
  const editing = sheet.target && sheet.target !== 'new' ? sheet.target : null
  const [form, setForm] = useState<{ title: string; body: string; pinned: boolean; expiresOn: string }>({
    title: editing?.title ?? '',
    body: editing?.body ?? '',
    pinned: editing?.pinned ?? false,
    expiresOn: editing?.expiresOn ?? '',
  })
  const errors = useFormErrors()
  const queryClient = useQueryClient()
  const toast = useToast()
  const today = todayIn(business.timeZone)

  const save = useMutation({
    mutationFn: (body: unknown) =>
      editing ? api(`/announcements/${editing.id}`, { method: 'PATCH', body }) : api('/announcements', { method: 'POST', body }),
    onSuccess: async (_answer, body) => {
      await refreshAnnouncements(queryClient)
      const ended = (body as { expiresOn: string | null }).expiresOn
      const message =
        ended && ended < today
          ? `Saved. Its last day, ${formatDate(ended, 'medium')}, has passed, so it is under Past.`
          : editing
            ? 'Post updated.'
            : 'Posted. Everyone on the team will see it.'
      toast({ message, tone: 'success' })
      sheet.hide()
    },
    onError: (error) => {
      if (!errors.showServerErrors(error)) toast({ message: failureMessage(error), tone: 'danger' })
    },
  })

  const change = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }))

  return (
    <FormSheet
      open={sheet.open}
      onClose={sheet.hide}
      title={editing ? 'Edit post' : 'New post'}
      description={editing ? undefined : 'Everyone on the team sees it, and you see who has read it.'}
      submitLabel={editing ? 'Save post' : 'Post'}
      busy={save.isPending}
      onSubmit={() => {
        const draft: AnnouncementDraft = { ...form, expiresOn: form.expiresOn || null }
        const body = errors.check(announcementSchema, draft)
        if (body) save.mutate(body)
      }}
    >
      <div ref={errors.ref} className={styles.fields}>
        <Field label="Title" error={errors.error('title')} required>
          <Input
            name="title"
            value={form.title}
            onChange={(event) => {
              errors.clear('title')
              change({ title: event.target.value })
            }}
            maxLength={120}
            autoComplete="off"
            enterKeyHint="next"
            data-autofocus
          />
        </Field>
        <MarkdownEditor
          label="Message"
          name="body"
          value={form.body}
          onChange={(body) => {
            errors.clear('body')
            change({ body })
          }}
          error={errors.error('body')}
          hint="Use the buttons for headings, bold, lists and links."
          required
          rows={7}
        />
        <Switch
          checked={form.pinned}
          onChange={(pinned) => change({ pinned })}
          label="Pin to the top"
          description="Pinned posts stay above newer ones until you unpin them."
          name="pinned"
        />
        <Field
          label="Last day to show it"
          hint="Optional. Staff stop seeing the post after this day. Leave it empty to keep the post up."
          error={errors.error('expiresOn')}
        >
          <Input
            type="date"
            name="expiresOn"
            value={form.expiresOn}
            min={editing ? undefined : today}
            onChange={(event) => {
              errors.clear('expiresOn')
              change({ expiresOn: event.target.value })
            }}
          />
        </Field>
      </div>
    </FormSheet>
  )
}
