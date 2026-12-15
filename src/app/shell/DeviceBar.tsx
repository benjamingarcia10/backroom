import { useEffect, useState } from 'react'
import { Tablet, TriangleAlert, X } from 'lucide-react'
import type { DeviceSummary } from '../../shared/api.ts'
import { api } from '../lib/api.ts'
import { setActing, useActing } from '../lib/pinGate.ts'
import { useLogTurn } from '../pages/Log/data.ts'
import { Button, Dialog, IconButton } from '../ui/index.ts'
import { PinPrompt } from './PinPrompt.tsx'
import styles from './DeviceBar.module.css'

/** Says this is the shop's shared device, and whose name the next action goes under until they tap Done. */
export function DeviceBar({ device }: { device: DeviceSummary }) {
  const acting = useActing()
  const [locking, setLocking] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const log = useLogTurn()

  useEffect(() => setActing(device.acting), [device.acting])

  const done = async () => {
    setConfirming(false)
    // Told and chosen: the changes go now, so the end of the turn does not report them as lost.
    log.discard()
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
            <Button size="sm" variant="primary" loading={locking} onClick={() => (log.pending > 0 ? setConfirming(true) : void done())}>
              Done
            </Button>
          </>
        ) : (
          <span className={styles.muted}>Tick something to enter your PIN.</span>
        )}
      </output>
      {log.lost && (
        <output className={styles.lost} data-testid="device-lost">
          <TriangleAlert aria-hidden="true" />
          <span>
            {log.lost.changes === 1 ? '1 change' : `${log.lost.changes} changes`} to {log.lost.name}’s shift log {log.lost.changes === 1 ? 'was' : 'were'} not
            saved, because the turn ended first.
          </span>
          <IconButton label="Dismiss" onClick={log.dismissLost}>
            <X />
          </IconButton>
        </output>
      )}
      <PinPrompt />
      <Dialog
        open={confirming && acting !== null && log.pending > 0}
        onClose={() => setConfirming(false)}
        title={log.pending === 1 ? '1 change is not saved yet' : `${log.pending} changes are not saved yet`}
        description="Your shift log is still saving. If you finish now, what is not saved is lost."
        footer={
          <>
            <Button data-autofocus onClick={() => setConfirming(false)}>
              Keep working
            </Button>
            <Button variant="danger" onClick={() => void done()}>
              Finish without saving
            </Button>
          </>
        }
      >
        <p>Keep working to see each field save, or to try again where one could not.</p>
      </Dialog>
    </div>
  )
}
