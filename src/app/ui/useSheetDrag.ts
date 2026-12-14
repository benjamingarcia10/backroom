import type { PointerEvent as ReactPointerEvent, RefObject } from 'react'
import { useRef } from 'react'
import { closeDialog } from '../lib/topLayer.ts'

const PHONE = '(max-width: 899.98px)'
const START_THRESHOLD = 6

interface Sample {
  y: number
  time: number
}

/** The further past the edge, the less the sheet follows. A hard stop would read as frozen. */
function rubberBand(overshoot: number, dimension: number): number {
  const constant = 0.55
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot))
}

/** Where a flick would come to rest, by the same decay a native scroll view uses. */
function project(velocity: number): number {
  const deceleration = 0.998
  return ((velocity / 1000) * deceleration) / (1 - deceleration)
}

function offsetFor(delta: number, height: number): number {
  return delta >= 0 ? delta : rubberBand(delta, height)
}

/**
 * Lets a phone user pull a sheet down by its header to dismiss it. The sheet
 * tracks the finger one to one, and on release its momentum decides between
 * closing and settling back.
 */
export function useSheetDrag(ref: RefObject<HTMLDialogElement | null>, enabled: boolean) {
  const gesture = useRef<{ startY: number; dragging: boolean; samples: Sample[] } | null>(null)

  if (!enabled) return {}

  function onPointerDown(event: ReactPointerEvent<HTMLElement>) {
    const dialog = ref.current
    if (!dialog || !matchMedia(PHONE).matches || event.button !== 0) return
    if (event.target instanceof Element && event.target.closest('button, a, input, select, textarea')) return
    for (const animation of dialog.getAnimations()) animation.cancel()
    gesture.current = { startY: event.clientY, dragging: false, samples: [{ y: event.clientY, time: event.timeStamp }] }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function onPointerMove(event: ReactPointerEvent<HTMLElement>) {
    const dialog = ref.current
    const state = gesture.current
    if (!dialog || !state) return
    const delta = event.clientY - state.startY
    if (!state.dragging && Math.abs(delta) < START_THRESHOLD) return
    state.dragging = true
    state.samples.push({ y: event.clientY, time: event.timeStamp })
    if (state.samples.length > 5) state.samples.shift()
    dialog.style.transition = 'none'
    dialog.style.translate = `0 ${offsetFor(delta, dialog.offsetHeight)}px`
  }

  function onPointerEnd(event: ReactPointerEvent<HTMLElement>) {
    const dialog = ref.current
    const state = gesture.current
    gesture.current = null
    if (!dialog || !state?.dragging) return

    const first = state.samples[0]
    const last = state.samples.at(-1)
    const elapsed = first && last ? last.time - first.time : 0
    const velocity = first && last && elapsed > 0 ? ((last.y - first.y) / elapsed) * 1000 : 0
    const offset = offsetFor(event.clientY - state.startY, dialog.offsetHeight)
    const dismiss = event.type !== 'pointercancel' && offset + project(velocity) > dialog.offsetHeight / 2

    // Restoring the stylesheet transition lets the sheet travel on from
    // where the finger left it, either off the edge or back to rest.
    dialog.style.transition = ''
    void dialog.offsetHeight
    if (dismiss) {
      dialog.style.translate = '0 100%'
      dialog.addEventListener('close', () => (dialog.style.translate = ''), { once: true })
      void closeDialog(dialog)
    } else {
      dialog.style.translate = ''
    }
  }

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: onPointerEnd,
    onPointerCancel: onPointerEnd,
    style: { touchAction: 'none' as const },
  }
}
