import { CalendarOff } from 'lucide-react'
import { Card, EmptyState, PageHeader } from '../ui/index.ts'

export default function TimeOffPage() {
  return (
    <>
      <PageHeader title="Time off" description="Days you are away and when you can work." />
      <Card>
        <EmptyState icon={<CalendarOff />} title="No time off requests">
          Requests and their answers will be listed here.
        </EmptyState>
      </Card>
    </>
  )
}
