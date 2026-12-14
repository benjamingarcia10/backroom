import { useState } from 'react'
import { LogOut } from 'lucide-react'
import type { Viewer } from '../../shared/api.ts'
import { ROLE_LABELS } from '../../shared/domain.ts'
import { signOut } from '../lib/bootstrap.ts'
import { setTheme, useTheme, type ThemeChoice } from '../lib/theme.ts'
import { Button, SegmentedControl, Sheet, type SegmentedOption } from '../ui/index.ts'
import styles from './AccountSheet.module.css'

const themeOptions: ReadonlyArray<SegmentedOption<ThemeChoice>> = [
  { value: 'system', label: 'Automatic' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

/** Who is signed in, how the app looks on this device, and the way out. */
export function AccountSheet({ open, onClose, viewer }: { open: boolean; onClose: () => void; viewer: Viewer }) {
  const theme = useTheme()
  const [leaving, setLeaving] = useState(false)

  return (
    <Sheet open={open} onClose={onClose} title={viewer.displayName} description={`${viewer.email} · ${ROLE_LABELS[viewer.role]}`}>
      <div className={styles.stack}>
        <section className={styles.section}>
          <h2 className={styles.heading}>Appearance</h2>
          <SegmentedControl label="Appearance" options={themeOptions} value={theme} onChange={setTheme} />
          <p className={styles.note}>Automatic follows this device. The choice is kept on this device only.</p>
        </section>
        <Button
          icon={<LogOut aria-hidden="true" />}
          loading={leaving}
          onClick={() => {
            setLeaving(true)
            signOut().catch(() => setLeaving(false))
          }}
        >
          Sign out
        </Button>
      </div>
    </Sheet>
  )
}
