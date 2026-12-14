import { ArrowLeftRight } from 'lucide-react'
import { Card, EmptyState, PageHeader } from '../ui/index.ts'

export default function TradesPage() {
  return (
    <>
      <PageHeader title="Trades" description="Offer a shift or cover one for a coworker." />
      <Card>
        <EmptyState icon={<ArrowLeftRight />} title="No shifts on offer">
          When someone offers a shift, it appears here for a coworker to pick up.
        </EmptyState>
      </Card>
    </>
  )
}
