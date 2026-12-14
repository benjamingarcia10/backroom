import { Users } from 'lucide-react'
import { Card, EmptyState, PageHeader } from '../ui/index.ts'

export default function PeoplePage() {
  return (
    <>
      <PageHeader title="People" description="The team and what each person can do." />
      <Card>
        <EmptyState icon={<Users />} title="No one has been invited yet">
          Everyone on the team, with their role, will be listed here.
        </EmptyState>
      </Card>
    </>
  )
}
