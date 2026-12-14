import { useDeferredValue, useId, useRef, useState } from 'react'
import { Bold, Heading2, Italic, Link2, List, ListOrdered } from 'lucide-react'
import { cx } from '../lib/cx.ts'
import { Field, Textarea } from './Field.tsx'
import { IconButton } from './IconButton.tsx'
import { Markdown } from './Markdown.tsx'
import { SegmentedControl } from './SegmentedControl.tsx'
import styles from './MarkdownEditor.module.css'

/* Not exported from index.ts, for the same reason as Markdown.tsx. */

export interface MarkdownEditorProps {
  label: string
  value: string
  onChange: (value: string) => void
  error?: string
  hint?: string
  required?: boolean
  name?: string
  rows?: number
  /**
   * `tabs` switches between writing and a preview. `split` shows them side by
   * side where the container is wide enough, and as tabs where it is not.
   */
  layout?: 'tabs' | 'split'
  /** Size of the preview text: match where the text will be read. */
  previewSize?: 'reading' | 'compact'
  autoFocus?: boolean
}

type Mode = 'write' | 'preview'

interface Edit {
  /** Wraps the selection, such as `**` for bold. */
  wrap?: string
  /** Starts each selected line, such as `- ` for a list. */
  prefix?: string | ((index: number) => string)
  /** Typed when nothing is selected. */
  placeholder: string
  /** For a link: what goes after the selected text. */
  after?: string
}

const TOOLS: Array<{ label: string; icon: typeof Bold; edit: Edit }> = [
  { label: 'Heading', icon: Heading2, edit: { prefix: '## ', placeholder: 'Heading' } },
  { label: 'Bold', icon: Bold, edit: { wrap: '**', placeholder: 'bold text' } },
  { label: 'Italic', icon: Italic, edit: { wrap: '_', placeholder: 'italic text' } },
  { label: 'Bulleted list', icon: List, edit: { prefix: '- ', placeholder: 'List item' } },
  { label: 'Numbered list', icon: ListOrdered, edit: { prefix: (index) => `${index + 1}. `, placeholder: 'First step' } },
  { label: 'Link', icon: Link2, edit: { wrap: '[', after: '](https://)', placeholder: 'link text' } },
]

function apply(value: string, start: number, end: number, edit: Edit): { value: string; start: number; end: number } {
  const selected = value.slice(start, end) || edit.placeholder
  if (edit.prefix) {
    const lineStart = value.lastIndexOf('\n', start - 1) + 1
    const block = value.slice(lineStart, end) || edit.placeholder
    const prefixed = block
      .split('\n')
      .map((line, index) => `${typeof edit.prefix === 'function' ? edit.prefix(index) : edit.prefix}${line}`)
      .join('\n')
    return { value: value.slice(0, lineStart) + prefixed + value.slice(Math.max(end, lineStart)), start: lineStart, end: lineStart + prefixed.length }
  }
  const open = edit.wrap ?? ''
  const close = edit.after ?? open
  const next = value.slice(0, start) + open + selected + close + value.slice(end)
  return { value: next, start: start + open.length, end: start + open.length + selected.length }
}

/** A Markdown field with formatting buttons and a live preview rendered the way readers will see it. */
export function MarkdownEditor({
  label,
  value,
  onChange,
  error,
  hint,
  required,
  name,
  rows = 8,
  layout = 'tabs',
  previewSize = 'compact',
  autoFocus,
}: MarkdownEditorProps) {
  const [mode, setMode] = useState<Mode>('write')
  const preview = useDeferredValue(value)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const previewId = useId()

  function format(edit: Edit) {
    const field = textarea.current
    if (!field) return
    const result = apply(value, field.selectionStart, field.selectionEnd, edit)
    onChange(result.value)
    requestAnimationFrame(() => {
      field.focus()
      field.setSelectionRange(result.start, result.end)
    })
  }

  return (
    <div className={cx(styles.editor, styles[layout])} data-mode={mode}>
      <div className={styles.bar}>
        <SegmentedControl
          label={`${label}: write or preview`}
          options={[
            { value: 'write', label: 'Write' },
            { value: 'preview', label: 'Preview' },
          ]}
          value={mode}
          onChange={setMode}
        />
        <div className={styles.tools} role="toolbar" aria-label="Formatting">
          {TOOLS.map((tool) => (
            <IconButton key={tool.label} label={tool.label} size="sm" onClick={() => format(tool.edit)} disabled={mode === 'preview'}>
              <tool.icon aria-hidden="true" />
            </IconButton>
          ))}
        </div>
      </div>
      <div className={styles.panes}>
        <div className={styles.write}>
          <Field label={label} hint={hint} error={error} required={required}>
            <Textarea
              ref={textarea}
              name={name}
              value={value}
              rows={rows}
              onChange={(event) => onChange(event.target.value)}
              className={styles.textarea}
              spellCheck
              data-autofocus={autoFocus || undefined}
            />
          </Field>
        </div>
        <section className={styles.preview} aria-labelledby={previewId}>
          <h3 id={previewId} className={styles.previewLabel}>
            Preview
          </h3>
          {preview.trim() ? (
            <Markdown source={preview} size={previewSize} />
          ) : (
            <p className={styles.empty}>Nothing to preview yet.</p>
          )}
        </section>
      </div>
    </div>
  )
}
