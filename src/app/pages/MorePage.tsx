import { ChevronRight } from 'lucide-react'
import { Link } from 'react-router'
import { Count } from '../shell/AppShell.tsx'
import { useNavBadges, useShell } from '../shell/useShell.ts'
import { Card, PageHeader } from '../ui/index.ts'
import styles from './MorePage.module.css'

/** The sections that do not fit in the phone tab bar. */
export default function MorePage() {
  const { phone, entries } = useShell()
  const listed = phone.overflow.length > 0 ? phone.overflow : entries
  const badges = useNavBadges(entries)

  return (
    <>
      <PageHeader title="More" />
      <Card flush>
        <ul className={styles.list}>
          {listed.map((entry) => (
            <li key={entry.id}>
              <Link to={entry.path} viewTransition className={styles.row}>
                <span className={styles.icon} aria-hidden="true">
                  <entry.icon />
                </span>
                <span className={styles.label}>{entry.label}</span>
                <Count entry={entry} count={badges.get(entry.id)} className={styles.count} />
                <ChevronRight className={styles.chevron} aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </>
  )
}
