import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { roleAtLeast } from '../../../shared/domain.ts'
import { todayIn } from '../../../shared/time.ts'
import { useSession } from '../../lib/bootstrap.ts'
import { PageHeader, SegmentedControl } from '../../ui/index.ts'
import { AvailabilityEditor } from '../Availability/AvailabilityEditor.tsx'
import { Approvals } from './Approvals.tsx'
import { usePendingTimeOffCount } from './data.ts'
import { MyRequests } from './MyRequests.tsx'
import styles from './TimeOff.module.css'

type View = 'approvals' | 'mine' | 'availability'

const DESCRIPTIONS: Record<View, string> = {
  approvals: 'Requests from the team, and the time off already approved.',
  mine: 'Days you are away.',
  availability: 'When you can work in a usual week.',
}

export default function TimeOffPage() {
  const { business, viewer } = useSession()
  const [params, setParams] = useSearchParams()
  const [now] = useState(() => new Date())
  const manages = roleAtLeast(viewer.role, 'manager')
  const waiting = usePendingTimeOffCount(manages)

  const views: Array<{ value: View; label: string }> = [
    ...(manages ? [{ value: 'approvals' as const, label: waiting > 0 ? `Approvals (${waiting})` : 'Approvals' }] : []),
    { value: 'mine', label: manages ? 'My requests' : 'Requests' },
    { value: 'availability', label: 'Availability' },
  ]
  // A manager opens this page to answer requests, and everyone else to ask.
  const asked = params.get('view')
  const view = views.find((entry) => entry.value === asked)?.value ?? (manages ? 'approvals' : 'mine')

  return (
    <>
      <PageHeader title="Time off" description={DESCRIPTIONS[view]} />
      <div className={styles.views}>
        <SegmentedControl label="View" options={views} value={view} onChange={(next) => setParams({ view: next }, { replace: true })} />
      </div>
      {view === 'approvals' ? (
        <Approvals />
      ) : view === 'mine' ? (
        <MyRequests viewer={viewer} today={todayIn(business.timeZone, now)} />
      ) : (
        <AvailabilityEditor />
      )}
    </>
  )
}
