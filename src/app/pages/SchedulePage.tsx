import { CalendarDays } from 'lucide-react'
import { Card, EmptyState, PageHeader } from '../ui/index.ts'

export default function SchedulePage() {
  return (
    <>
      <PageHeader title="Schedule" description="Who is working, by day and by week." />
      <Card>
        <EmptyState icon={<CalendarDays />} title="No schedule published yet">
          Once a manager publishes a week, everyone's shifts show up here.
        </EmptyState>
      </Card>
    </>
  )
}
