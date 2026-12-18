import { useEffect } from 'react'
import { CircleAlert } from 'lucide-react'
import { useSearchParams } from 'react-router'
import type { SignInError } from '../../../shared/api.ts'
import { useBootstrap } from '../../lib/bootstrap.ts'
import { PRODUCT_NAME } from '../../shell/product.ts'
import { Button } from '../../ui/index.ts'
import styles from './SignInPage.module.css'

/** One sentence for each way a sign-in can end back here. The codes come from the Worker's callback. */
const PROBLEMS: Record<string, string> = {
  cancelled: 'Sign-in was cancelled. Try again when you are ready.',
  expired: 'That sign-in took too long or was started in another tab. Try again.',
  google: 'Google could not confirm your account. Try again in a moment.',
  not_owner: 'This app has not been set up yet. Only the owner named when it was deployed can set it up.',
  not_invited: 'That Google account is not on the team. Ask a manager to invite that email address, then sign in again.',
  other_account:
    'That email address joined the team with a different Google account. Sign in with that account, or ask a manager to remove the address and invite it again.',
  shared_device:
    'This browser is the shop’s shared device, so nobody signs in on it. To sign in here, a manager first removes it under Devices on their own phone or computer.',
} satisfies Record<SignInError, string>

export default function SignInPage() {
  const { data } = useBootstrap()
  const [params] = useSearchParams()
  const problem = PROBLEMS[params.get('error') ?? '']
  const name = data?.businessName ?? PRODUCT_NAME
  const returnTo = params.get('return')

  useEffect(() => {
    document.title = `Sign in · ${name}`
  }, [name])

  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <span className={styles.mark} aria-hidden="true">
          {Array.from(name.trim())[0]?.toUpperCase()}
        </span>
        <h1 className={styles.title} data-testid="sign-in-name">
          {name}
        </h1>
        <p className={styles.lead}>
          {data?.setup === false
            ? 'Sign in with the owner’s Google account to set up your business.'
            : 'Sign in to see your schedule and the rest of the team’s day.'}
        </p>

        {problem && (
          <p className={styles.problem} role="alert">
            <CircleAlert aria-hidden="true" />
            <span>{problem}</span>
          </p>
        )}

        {/* A plain form, so signing in is an ordinary navigation that works before any script runs. */}
        <form method="get" action="/api/auth/google/start" className={styles.form}>
          {returnTo && <input type="hidden" name="return" value={returnTo} />}
          <Button type="submit" variant="primary" fullWidth icon={<GoogleMark />}>
            Continue with Google
          </Button>
        </form>
        <p className={styles.note}>Use the Google account your manager invited. No password is kept here.</p>
      </div>
      <footer className={styles.footer}>
        {data?.businessName && <p>Runs on {PRODUCT_NAME}</p>}
        {/* A plain link, not the router's: the privacy page is a static file outside the app. */}
        <a href="/privacy">Privacy</a>
      </footer>
    </main>
  )
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <path d="M21.35 11.1H12v2.9h5.35c-.5 2.4-2.55 3.9-5.35 3.9a5.9 5.9 0 1 1 0-11.8c1.5 0 2.85.55 3.9 1.45l2.15-2.15A8.9 8.9 0 0 0 12 3a9 9 0 1 0 0 18c5.2 0 8.65-3.65 8.65-8.8 0-.4-.05-.75-.1-1.1Z" />
    </svg>
  )
}
