import { useEffect, useState } from 'react'
import { Tablet } from 'lucide-react'
import type { DeviceSummary } from '../../shared/api.ts'
import { api } from '../lib/api.ts'
import { setActing, useActing } from '../lib/pinGate.ts'
import { Button } from '../ui/index.ts'
import { PinPrompt } from './PinPrompt.tsx'
import styles from './DeviceBar.module.css'

/** Says this is the shop's shared device, and whose name the next action goes under until they tap Done. */
export function DeviceBar({ device }: { device: DeviceSummary }) {
  const acting = useActing()
  const [locking, setLocking] = useState(false)

  useEffect(() => setActing(device.acting), [device.acting])

  const done = async () => {
    setLocking(true)
    try {
      await api('/device/lock', { method: 'POST' })
    } finally {
      setActing(null)
      setLocking(false)
    }
  }

  return (
    <div className={styles.bar} data-testid="device-bar">
      <span className={styles.place}>
        <Tablet aria-hidden="true" />
        <span>
          Shared device <span className={styles.muted}>· {device.locationName}</span>
        </span>
      </span>
      <output className={styles.acting}>
        {acting ? (
          <>
            <span>
              Working as <strong>{acting.displayName}</strong>
            </span>
            <Button size="sm" variant="primary" loading={locking} onClick={() => void done()}>
              Done
            </Button>
          </>
        ) : (
          <span className={styles.muted}>Tick something to enter your PIN.</span>
        )}
      </output>
      <PinPrompt />
    </div>
  )
}
