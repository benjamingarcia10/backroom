import { DATABASE_CLAIMED_MESSAGE } from '../../shared/fingerprint.ts'
import { MIN_KEY_LENGTH } from '../../shared/keys.ts'
import { Card, PageHeader } from '../ui/index.ts'
import styles from './RefusedPage.module.css'

export const REBIND_COMMAND = 'npm run setup -- --name <this-copy-name> --new-session-key'

/**
 * What a copy shows when its Worker refused to open the database. It states
 * nothing from the server or the database. One question comes first, because
 * the two ways a copy gets here need opposite answers, and the command for
 * one is the wrong tool for the other.
 */
export function DatabaseClaimedPage() {
  return (
    <main className={styles.page}>
      <PageHeader title="This copy of Backroom cannot open its database" description={DATABASE_CLAIMED_MESSAGE} />
      <p className={styles.question}>Did you just set this copy up?</p>
      <Card title="Yes, this copy is new" description="It was pointed at a database that another copy of Backroom already uses.">
        <p className={styles.text}>
          Give this copy a database of its own. Delete only this copy’s Worker, not the database, then make the copy again with a new name and a new database name. The other copy and its data are untouched.
        </p>
        <p className={styles.text}>
          To delete the Worker: in the Cloudflare dashboard open Workers &amp; Pages and select this copy’s Worker, the one this page’s address belongs to. Open Settings, scroll to the end, and choose Delete. Leave everything under D1 databases as it is.
        </p>
        <p className={styles.text}>Do not run the command further down. It is for the other case, and it will refuse a new copy.</p>
        <p className={styles.guide}>Guide: docs/deploy.md in the Backroom repository, section “A second copy on the same account”.</p>
      </Card>
      <Card title="No, it was working and then its SESSION_KEY was changed" description="Only this case. The data is safe and still belongs to this copy.">
        <p className={styles.text}>On the computer where Backroom was set up, in its folder, run this, with the copy’s Worker name from Cloudflare in place of &lt;this-copy-name&gt;:</p>
        <pre className={styles.command}>
          <code>{REBIND_COMMAND}</code>
        </pre>
        <p className={styles.text}>
          It reads from Cloudflare which database this copy uses and checks the database is this copy’s own, then asks you to type both names. Afterwards everyone signs in again, and PINs and shared devices are set up again.
        </p>
        <p className={styles.guide}>Guide: docs/deploy.md in the Backroom repository, section “A new SESSION_KEY”.</p>
      </Card>
    </main>
  )
}

/** What a copy shows when either of its two keys will not do. Which one, and why, is in the Worker's answer; the page covers both. */
export function NotConfiguredPage() {
  return (
    <main className={styles.page}>
      <PageHeader
        title="This copy of Backroom is not set up yet"
        description={`It serves nothing until its two secret keys, SESSION_KEY and TOKEN_KEY, are each set to a new random value of ${MIN_KEY_LENGTH} characters or more. One of them is missing, too short, or an example value.`}
      />
      <Card title="Set the keys">
        <p className={styles.text}>
          In the Cloudflare dashboard, open Workers &amp; Pages and select this copy’s Worker. Open Settings, then Variables and Secrets, and give SESSION_KEY and TOKEN_KEY each a new random value. A password manager’s generator makes one. A value that is already there is replaced only here: npm run setup keeps the keys a Worker has.
        </p>
        <p className={styles.text}>On your own computer, npm run dev-vars makes both keys for local development.</p>
        <p className={styles.guide}>Guide: docs/deploy.md in the Backroom repository, section “The five answers”.</p>
      </Card>
    </main>
  )
}
