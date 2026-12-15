import { DATABASE_CLAIMED_MESSAGE, MISSING_KEY_MESSAGE } from '../../shared/fingerprint.ts'
import { Card, PageHeader } from '../ui/index.ts'
import styles from './RefusedPage.module.css'

export const REBIND_COMMAND = 'npm run setup -- --name <this-copy-name> --new-session-key'

/**
 * What a copy shows when its Worker refused to open the database. It names
 * nothing from the database: only the two ways a copy gets here, so the
 * person can tell which is theirs, and what to do for each.
 */
export function DatabaseClaimedPage() {
  return (
    <main className={styles.page}>
      <PageHeader title="This copy of Backroom cannot open its data" description={`${DATABASE_CLAIMED_MESSAGE} Which of these is true for you?`} />
      <Card title="You have just made this copy" description="It was pointed at a database another copy of Backroom already uses.">
        <p className={styles.text}>
          Give this copy a database of its own. In Cloudflare, delete only this copy’s Worker, not the database, and make the copy again with a new database name. The other copy and its data are untouched.
        </p>
        <p className={styles.guide}>Guide: docs/deploy.md in the Backroom repository, section “A second copy on the same account”.</p>
      </Card>
      <Card title="This copy was working before" description="Its secret key, SESSION_KEY, was changed. Your data is safe.">
        <p className={styles.text}>On the computer where Backroom was set up, in its folder, run this, with the copy’s Worker name from Cloudflare in place of &lt;this-copy-name&gt;:</p>
        <pre className={styles.command}>
          <code>{REBIND_COMMAND}</code>
        </pre>
        <p className={styles.text}>
          It asks for the database too, if its name differs from the Worker’s. It binds the database to the new key; everyone then signs in again, and PINs, shared devices and Google Calendar are set up again.
        </p>
        <p className={styles.guide}>Guide: docs/deploy.md in the Backroom repository, section “A new SESSION_KEY”.</p>
      </Card>
    </main>
  )
}

/** What a copy with no SESSION_KEY shows: which secret is missing and where it goes. */
export function MissingKeyPage() {
  return (
    <main className={styles.page}>
      <PageHeader title="This copy of Backroom is not set up yet" description={MISSING_KEY_MESSAGE} />
    </main>
  )
}
