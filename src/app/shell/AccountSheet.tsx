import { useState } from 'react'
import { LogOut } from 'lucide-react'
import type { DeviceSummary, Viewer } from '../../shared/api.ts'
import { ROLE_LABELS } from '../../shared/domain.ts'
import { signOut, useSession } from '../lib/bootstrap.ts'
import { setTheme, useTheme, type ThemeChoice } from '../lib/theme.ts'
import { Button, SegmentedControl, Sheet, type SegmentedOption } from '../ui/index.ts'
import { InstallHint } from './InstallHint.tsx'
import { PinSetting } from './PinSetting.tsx'
import styles from './AccountSheet.module.css'

const themeOptions: ReadonlyArray<SegmentedOption<ThemeChoice>> = [
  { value: 'system', label: 'Automatic' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

interface AccountSheetProps {
  open: boolean
  onClose: () => void
  viewer: Viewer
  device: DeviceSummary | null
}

/**
 * Who is signed in, how the app looks on this device, and the way out. On a
 * shared device it names the device instead, and has no way out: only a
 * manager, from another phone or computer, can remove it.
 */
export function AccountSheet({ open, onClose, viewer, device }: AccountSheetProps) {
  const theme = useTheme()
  const { business } = useSession()
  const [leaving, setLeaving] = useState(false)

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={device ? device.name : viewer.displayName}
      description={device ? `Shared device · ${device.locationName}` : `${viewer.email} · ${ROLE_LABELS[viewer.role]}`}
    >
      <div className={styles.stack}>
        <section className={styles.section}>
          <h2 className={styles.heading}>Appearance</h2>
          <SegmentedControl label="Appearance" options={themeOptions} value={theme} onChange={setTheme} />
          <p className={styles.note}>Automatic follows this device. The choice is kept on this device only.</p>
        </section>
        {!device && business.modules.includes('shared_devices') && <PinSetting />}
        <InstallHint />
        {device ? (
          <p className={styles.note}>
            Everyone here uses this device with their own PIN. To stop using it as a shared device, a manager removes it under Devices on their own
            phone or computer.
          </p>
        ) : (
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
        )}
      </div>
    </Sheet>
  )
}
