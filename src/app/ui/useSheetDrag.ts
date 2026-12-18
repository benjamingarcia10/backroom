import type { PointerEvent as ReactPointerEvent, RefObject } from 'react'
import { useState } from 'react'
import { closeDialog } from '../lib/topLayer.ts'
import { DRAG_THRESHOLD, offsetAt, release, settleMotion, startGesture, track, velocityAt, type SheetGesture } from './sheetGesture.ts'

const PHONE = '(max-width: 899.98px)'
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

/** The sheet's current place below rest, read mid-animation as well as at rest. */
function currentOffset(dialog: HTMLDialogElement): number {
  const [, y = '0'] = getComputedStyle(dialog).translate.split(' ')
  return y.endsWith('%') ? (Number.parseFloat(y) / 100) * dialog.offsetHeight : Number.parseFloat(y) || 0
}

async function dismiss(dialog: HTMLDialogElement) {
  await closeDialog(dialog)
  await Promise.allSettled(dialog.getAnimations().map((animation) => animation.finished))
  dialog.style.translate = ''
  dialog.style.transition = ''
}

/**
 * One sheet's drag. The sheet tracks the finger one to one, and on release
 * it travels on at the finger's speed, either off the edge or back to rest.
 */
function sheetDrag(ref: RefObject<HTMLDialogElement | null>) {
  let gesture: SheetGesture | null = null
  let releasing: Animation | null = null

  /** Stops whatever the sheet was doing and pins it where it is, for the finger to take over. */
  function grab(dialog: HTMLDialogElement, offset: number) {
    for (const animation of dialog.getAnimations()) animation.cancel()
    releasing = null
    dialog.style.transition = 'none'
    dialog.style.translate = `0 ${offset}px`
  }

  function begin(y: number, time: number): boolean {
    const dialog = ref.current
    if (!dialog || !matchMedia(PHONE).matches) return false
    const origin = currentOffset(dialog)
    gesture = startGesture(y, time, origin)
    // A touch on a sheet still moving from the last release catches it.
    if (releasing?.playState === 'running') {
      grab(dialog, origin)
      gesture.phase = 'dragging'
    }
    return true
  }

  function move(y: number, time: number) {
    const dialog = ref.current
    if (!dialog || !gesture) return
    if (gesture.phase === 'pressed') {
      if (Math.abs(y - gesture.startY) < DRAG_THRESHOLD) return
      gesture.phase = 'dragging'
      grab(dialog, gesture.origin)
    }
    track(gesture, y, time)
    dialog.style.translate = `0 ${offsetAt(gesture, y, dialog.offsetHeight)}px`
  }

  function end(y: number, time: number, cancelled: boolean) {
    const dialog = ref.current
    const state = gesture
    gesture = null
    if (!dialog || state?.phase !== 'dragging') return

    track(state, y, time)
    const offset = offsetAt(state, y, dialog.offsetHeight)
    const velocity = velocityAt(state.samples, time)
    const next = cancelled ? { kind: 'settle' as const, ...settleMotion(offset, velocity) } : release(offset, velocity, dialog.offsetHeight)
    const still = matchMedia(REDUCED_MOTION).matches

    if (next.kind === 'settle') {
      // The rest position is restored while transitions are off, so only the animation below moves the sheet.
      dialog.style.translate = ''
      void dialog.offsetHeight
      dialog.style.transition = ''
      if (!still && next.duration > 0) {
        releasing = dialog.animate({ translate: [`0 ${offset}px`, '0 0'] }, { duration: next.duration, easing: next.easing })
      }
      return
    }

    // Under reduced motion the sheet fades out from where the finger left it.
    if (still) {
      dialog.style.transition = ''
      void dismiss(dialog)
      return
    }
    // Parked at the closed position, so closing has no distance left to slide a second time.
    dialog.style.translate = '0 100%'
    void dialog.offsetHeight
    dialog.style.transition = ''
    const animation = dialog.animate({ translate: [`0 ${offset}px`, '0 100%'] }, { duration: next.duration, easing: next.easing })
    releasing = animation
    animation.finished.then(
      () => {
        releasing = null
        void dismiss(dialog)
      },
      // Cancelled by a finger catching the sheet on its way out.
      () => {},
    )
  }

  return { begin, move, end }
}

/** Lets a phone user pull a sheet down by its header to dismiss it. */
export function useSheetDrag(ref: RefObject<HTMLDialogElement | null>, enabled: boolean) {
  const [drag] = useState(() => sheetDrag(ref))

  if (!enabled) return {}

  return {
    handle: {
      onPointerDown(event: ReactPointerEvent<HTMLElement>) {
        if (event.button !== 0) return
        if (event.target instanceof Element && event.target.closest('button, a, input, select, textarea')) return
        if (drag.begin(event.clientY, event.timeStamp)) event.currentTarget.setPointerCapture(event.pointerId)
      },
      onPointerMove: (event: ReactPointerEvent<HTMLElement>) => drag.move(event.clientY, event.timeStamp),
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => drag.end(event.clientY, event.timeStamp, false),
      onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => drag.end(event.clientY, event.timeStamp, true),
      style: { touchAction: 'none' as const },
    },
  }
}
