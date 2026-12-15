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

/**
 * What a copy shows when one of its two keys will not do. The Worker's message
 * names that one key, so only it is replaced: a new SESSION_KEY on a copy that
 * was working would also lock it out of its own database.
 */
export function NotConfiguredPage({ message }: { message: string }) {
  return (
    <main className={styles.page}>
      <PageHeader title="This copy of Backroom is not set up yet" description={message} />
      <Card title="Set the key">
        <p className={styles.text}>
          In the Cloudflare dashboard, open Workers &amp; Pages and select this copy’s Worker. Open Settings, then Variables and Secrets, and give only the secret named above a new random value of {MIN_KEY_LENGTH} characters or more. A password manager’s generator makes one. A value that is already there is replaced only here: npm run setup keeps the keys a Worker has.
        </p>
        <p className={styles.text}>If this copy was working before, do not change SESSION_KEY. Run this instead, on the computer where Backroom was set up, with the copy’s Worker name in place of &lt;this-copy-name&gt;:</p>
        <pre className={styles.command}>
          <code>{REBIND_COMMAND}</code>
        </pre>
        <p className={styles.text}>On your own computer, npm run dev-vars makes both keys for local development.</p>
        <p className={styles.guide}>Guide: docs/deploy.md in the Backroom repository, section “The five answers”.</p>
      </Card>
    </main>
  )
}
