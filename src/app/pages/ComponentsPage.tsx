import { useState } from 'react'
import { Check, Plus, Trash2 } from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  Field,
  FormSheet,
  IconButton,
  Input,
  List,
  ListRow,
  PageHeader,
  ReorderList,
  SegmentedControl,
  Select,
  Sheet,
  Skeleton,
  Switch,
  Textarea,
  useToast,
} from '../ui/index.ts'
import { MarkdownEditor } from '../ui/MarkdownEditor.tsx'
import styles from './ComponentsPage.module.css'

type View = 'day' | 'week'

/** A living reference for the shared components. It is not linked from the navigation. */
export default function ComponentsPage() {
  const toast = useToast()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [view, setView] = useState<View>('week')
  const [name, setName] = useState('')
  const [formOpen, setFormOpen] = useState(false)
  const [reminders, setReminders] = useState(true)
  const [notes, setNotes] = useState('## Closing\n\nLock the **back door** first.\n\n- Lights off\n- [Rota](https://example.com)\n\n<script>shown as text</script>')
  const [steps, setSteps] = useState(['Unlock the door', 'Lights on', 'Count the float'])

  return (
    <>
      <PageHeader
        title="Components"
        description="The shared building blocks, as every page should use them."
        actions={
          <Button variant="primary" icon={<Plus aria-hidden="true" />} onClick={() => setSheetOpen(true)}>
            Open sheet
          </Button>
        }
      />
      <div className={styles.stack}>
        <Card title="Buttons">
          <div className={styles.row}>
            <Button variant="primary">Primary</Button>
            <Button>Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="danger" icon={<Trash2 aria-hidden="true" />}>
              Delete
            </Button>
            <Button loading>Saving</Button>
            <Button disabled>Disabled</Button>
            <Button size="sm">Small</Button>
            <IconButton label="Add">
              <Plus aria-hidden="true" />
            </IconButton>
          </div>
        </Card>

        <Card title="Fields">
          <div className={styles.form}>
            <Field label="Name" hint="As it should appear on the schedule." required>
              <Input value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" />
            </Field>
            <Field label="Email" error="Enter an email address, such as sam@example.com.">
              <Input type="email" defaultValue="sam@" autoComplete="off" />
            </Field>
            <Field label="Role">
              <Select defaultValue="staff">
                <option value="staff">Staff</option>
                <option value="manager">Manager</option>
                <option value="owner">Owner</option>
              </Select>
            </Field>
            <Field label="Note">
              <Textarea rows={3} />
            </Field>
          </div>
        </Card>

        <Card title="Choices and status">
          <div className={styles.row}>
            <SegmentedControl
              label="View"
              options={[
                { value: 'day', label: 'Day' },
                { value: 'week', label: 'Week' },
              ]}
              value={view}
              onChange={setView}
            />
            <Badge>Draft</Badge>
            <Badge tone="accent">Published</Badge>
            <Badge tone="success" icon={<Check aria-hidden="true" />}>
              Approved
            </Badge>
            <Badge tone="warning">Requested</Badge>
            <Badge tone="danger">Declined</Badge>
            <Badge tone="info">Offered</Badge>
          </div>
          <Switch
            checked={reminders}
            onChange={setReminders}
            label="Shift reminders"
            description="A switch takes effect as it is flipped."
          />
        </Card>

        <Card title="List" flush>
          <List label="Example list">
            <ListRow title="A row that opens something" detail="With a second line" trailing={<Badge>Draft</Badge>} onClick={() => setFormOpen(true)} />
            <ListRow title="A row that only shows something" trailing="9:00 AM – 5:00 PM" />
          </List>
        </Card>

        <Card title="Reorder">
          <ReorderList
            label="Steps"
            items={steps}
            getKey={(step) => step}
            getName={(step) => step}
            onReorder={setSteps}
            renderItem={(step) => <span className={styles.reorderItem}>{step}</span>}
          />
        </Card>
        <Card title="Overlays">
          <div className={styles.row}>
            <Button onClick={() => setDialogOpen(true)}>Open dialog</Button>
            <Button onClick={() => setSheetOpen(true)}>Open sheet</Button>
            <Button onClick={() => setFormOpen(true)}>Open form sheet</Button>
            <Button onClick={() => toast({ message: 'Schedule published.', tone: 'success' })}>Show toast</Button>
            <Button
              onClick={() =>
                toast({ message: 'Shift removed.', action: { label: 'Undo', onAction: () => toast({ message: 'Shift restored.' }) } })
              }
            >
              Show toast with undo
            </Button>
          </div>
        </Card>

        <Card title="Markdown" description="Imported from ui/Markdown.tsx and ui/MarkdownEditor.tsx directly, never from the index, so the parser loads only with the pages that use it.">
          <MarkdownEditor label="Notes" value={notes} onChange={setNotes} hint="Write, then look at Preview." rows={6} />
        </Card>

        <Card title="Loading and empty">
          <div className={styles.skeletons} data-testid="skeletons">
            <Skeleton width="40%" height="1.25rem" />
            <Skeleton height="1rem" />
            <Skeleton width="70%" height="1rem" />
          </div>
          <EmptyState title="Nothing here yet" action={<Button variant="primary">Add the first one</Button>}>
            An empty state says what will appear and offers the next step.
          </EmptyState>
        </Card>
      </div>

      <Dialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title="Remove this shift?"
        description="The person is told and their calendar is updated."
        footer={
          <>
            <Button data-autofocus onClick={() => setDialogOpen(false)}>
              Keep shift
            </Button>
            <Button variant="danger" onClick={() => setDialogOpen(false)}>
              Remove shift
            </Button>
          </>
        }
      >
        <p>This cannot be undone after the week is published.</p>
      </Dialog>

      <Sheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title="Add a note"
        footer={
          <>
            <Button onClick={() => setSheetOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => setSheetOpen(false)}>
              Save note
            </Button>
          </>
        }
      >
        <Field label="Note" hint="Everyone on the shift can read it.">
          <Textarea rows={3} data-autofocus />
        </Field>
      </Sheet>

      <FormSheet
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title="Rename the shift"
        submitLabel="Save name"
        onSubmit={() => setFormOpen(false)}
        danger={
          <Button variant="ghost" onClick={() => setFormOpen(false)}>
            Remove shift
          </Button>
        }
      >
        <Field label="Shift name">
          <Input defaultValue="Opening" autoComplete="off" data-autofocus />
        </Field>
      </FormSheet>
    </>
  )
}
