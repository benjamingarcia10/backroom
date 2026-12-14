import { Megaphone } from 'lucide-react'
import { Card, EmptyState, PageHeader } from '../ui/index.ts'

export default function AnnouncementsPage() {
  return (
    <>
      <PageHeader title="Announcements" description="News and notices for the whole team." />
      <Card>
        <EmptyState icon={<Megaphone />} title="Nothing posted yet">
          News from your managers will be posted here.
        </EmptyState>
      </Card>
    </>
  )
}
