import { useState } from 'react'
import { CalendarDays, ListChecks, Megaphone } from 'lucide-react'
import { useBootstrap } from '../lib/bootstrap.ts'
import { Card, EmptyState, PageHeader } from '../ui/index.ts'
import styles from './TodayPage.module.css'

export default function TodayPage() {
  const timeZone = useBootstrap().data?.business?.timeZone
  const [now] = useState(() => new Date())
  const today = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone }).format(now)

  return (
    <>
      <PageHeader title="Today" description={today} />
      <div className={styles.grid}>
        <Card title="Your shift">
          <EmptyState icon={<CalendarDays />} title="No shift today">
            Your shifts appear here once the schedule is published.
          </EmptyState>
        </Card>
        <Card title="Tasks">
          <EmptyState icon={<ListChecks />} title="Nothing to do yet">
            Tasks and checklists for the day will be listed here.
          </EmptyState>
        </Card>
        <Card title="Announcements" className={styles.wide}>
          <EmptyState icon={<Megaphone />} title="Nothing new">
            Unread announcements will show up here.
          </EmptyState>
        </Card>
      </div>
    </>
  )
}
