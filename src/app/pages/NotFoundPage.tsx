import { Compass } from 'lucide-react'
import { Link } from 'react-router'
import { Card, EmptyState, PageHeader } from '../ui/index.ts'
import styles from './NotFoundPage.module.css'

export default function NotFoundPage() {
  return (
    <>
      <PageHeader title="Page not found" />
      <Card>
        <EmptyState
          icon={<Compass />}
          title="Nothing lives at this address"
          action={
            <Link to="/" viewTransition className={styles.link}>
              Go to Today
            </Link>
          }
        >
          The link may be old, or the section may be switched off for this business.
        </EmptyState>
      </Card>
    </>
  )
}
