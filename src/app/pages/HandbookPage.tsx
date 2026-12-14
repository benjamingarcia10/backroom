import { BookOpen } from 'lucide-react'
import { Card, EmptyState, PageHeader } from '../ui/index.ts'

export default function HandbookPage() {
  return (
    <>
      <PageHeader title="Handbook" description="How things are done here." />
      <Card>
        <EmptyState icon={<BookOpen />} title="The handbook is empty">
          Procedures and policies will be kept here as pages.
        </EmptyState>
      </Card>
    </>
  )
}
