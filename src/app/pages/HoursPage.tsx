import { Clock } from 'lucide-react'
import { Card, EmptyState, PageHeader } from '../ui/index.ts'

export default function HoursPage() {
  return (
    <>
      <PageHeader title="Hours" description="Scheduled hours for each pay period." />
      <Card>
        <EmptyState icon={<Clock />} title="No hours to show yet">
          Hours are added up from the published schedule for each pay period.
        </EmptyState>
      </Card>
    </>
  )
}
