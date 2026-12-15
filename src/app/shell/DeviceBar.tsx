import { useEffect, useState } from 'react'
import { Tablet, TriangleAlert, X } from 'lucide-react'
import type { DeviceSummary } from '../../shared/api.ts'
import { TURN_MAX_MINUTES } from '../../shared/domain.ts'
import { api } from '../lib/api.ts'
import { askForPin, dropChangesOf, setActing, useActing, useTurnEnded, type TurnEnded } from '../lib/pinGate.ts'
import { useLogTurn } from '../pages/Log/data.ts'
import { usePendingTicks } from '../pages/Today/tickQueue.ts'
import { Button, Dialog, IconButton } from '../ui/index.ts'
import { PinPrompt } from './PinPrompt.tsx'
import styles from './DeviceBar.module.css'

const changes = (count: number) => (count === 1 ? '1 change' : `${count} changes`)
const wasOrWere = (count: number) => (count === 1 ? 'was' : 'were')

/** What the person whose turn ended needs to know: what was not saved, and whether the turn reached its limit. */
function endedMessage({ name, changes: count, capped }: TurnEnded): string {
  if (!capped) return `${changes(count)} by ${name} ${wasOrWere(count)} not saved, because the turn ended first.`
  const limit = `${name}’s turn reached its ${TURN_MAX_MINUTES} minute limit`
  return count > 0 ? `${limit}, so ${changes(count)} ${wasOrWere(count)} not saved.` : `${limit}.`
}

/** Says this is the shop's shared device, and whose name the next action goes under until they tap Done. */
export function DeviceBar({ device }: { device: DeviceSummary }) {
  const acting = useActing()
  const [locking, setLocking] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const log = useLogTurn()
  const ticks = usePendingTicks()
  const turn = useTurnEnded()
  const pending = log.pending + (acting ? [...ticks.values()].filter((tick) => tick.actingAs === acting.personId).length : 0)

  useEffect(() => setActing(device.acting), [device.acting])

  const done = async () => {
    setConfirming(false)
    // Told and chosen: the changes go now, so the end of the turn does not report them as lost.
    if (acting) dropChangesOf(acting.personId)
    setLocking(true)
    try {
      await api('/device/lock', { method: 'POST', actingAs: null })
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
            <Button size="sm" variant="primary" loading={locking} onClick={() => (pending > 0 ? setConfirming(true) : void done())}>
              Done
            </Button>
          </>
        ) : (
          <span className={styles.muted}>Tick something to enter your PIN.</span>
        )}
      </output>
      {turn.ended && (
        <output className={styles.lost} data-testid="device-lost">
          <TriangleAlert aria-hidden="true" />
          <span>{endedMessage(turn.ended)}</span>
          {turn.ended.capped && !acting && (
            <Button size="sm" onClick={() => void askForPin().then((person) => person && turn.dismiss())}>
              Enter PIN again
            </Button>
          )}
          <IconButton label="Dismiss" onClick={turn.dismiss}>
            <X />
          </IconButton>
        </output>
      )}
      <PinPrompt />
      <Dialog
        open={confirming && acting !== null && pending > 0}
        onClose={() => setConfirming(false)}
        title={`${changes(pending)} ${pending === 1 ? 'is' : 'are'} not saved yet`}
        description="Some of what you did is still saving. If you finish now, what is not saved is lost."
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
        <p>Keep working to see each change save, or to try again where one could not.</p>
      </Dialog>
    </div>
  )
}
