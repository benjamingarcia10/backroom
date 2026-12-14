import { Download, Share } from 'lucide-react'
import { promptInstall, useInstallWay } from '../lib/install.ts'
import { Button } from '../ui/index.ts'
import styles from './AccountSheet.module.css'

/** How to put the app on this device's home screen, in the way this browser allows. */
export function InstallHint() {
  const way = useInstallWay()
  if (way === 'installed') return null
  return (
    <section className={styles.section} data-testid="install-hint">
      <h2 className={styles.heading}>Home screen</h2>
      {way === 'prompt' ? (
        <Button icon={<Download aria-hidden="true" />} onClick={() => void promptInstall()}>
          Install the app
        </Button>
      ) : way === 'share_menu' ? (
        <p className={styles.note}>
          Tap <Share aria-label="Share" className={styles.inlineIcon} /> Share, then Add to Home Screen. The app then opens full screen, without the
          browser around it.
        </p>
      ) : (
        <p className={styles.note}>Open the browser’s menu and choose Install app or Add to Home screen, to open it full screen like any other app.</p>
      )}
    </section>
  )
}
