import type { PointerEvent as ReactPointerEvent, RefObject } from 'react'
import { useEffect, useRef, useState } from 'react'
import { closeDialog } from '../lib/topLayer.ts'
import { DRAG_THRESHOLD, offsetAt, release, settleMotion, startGesture, track, velocityAt, type SheetGesture } from './sheetGesture.ts'

const PHONE = '(max-width: 899.98px)'
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

/** Editing text inside the body needs the finger for itself. */
const TEXT_CONTROLS = 'input, select, textarea, [contenteditable]'

/** The sheet's current place below rest, read mid-animation as well as at rest. */
function currentOffset(dialog: HTMLDialogElement): number {
  const [, y = '0'] = getComputedStyle(dialog).translate.split(' ')
  return y.endsWith('%') ? (Number.parseFloat(y) / 100) * dialog.offsetHeight : Number.parseFloat(y) || 0
}

/** True when nothing between the touched element and the body is scrolled away from its top. */
function atTop(target: EventTarget | null, body: HTMLElement): boolean {
  for (let element = target instanceof Element ? target : null; element; element = element.parentElement) {
    if (element.scrollTop > 0) return false
    if (element === body) return true
  }
  return true
}

async function dismiss(dialog: HTMLDialogElement) {
  await closeDialog(dialog)
  await Promise.allSettled(dialog.getAnimations().map((animation) => animation.finished))
  dialog.style.translate = ''
  dialog.style.transition = ''
}

/**
 * One sheet's drag, fed by its header's pointer events and its body's touch
 * events alike. The sheet tracks the finger one to one, and on release it
 * travels on at the finger's speed, either off the edge or back to rest.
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

  /** For a touch on the body. Only a pull down from the top moves the sheet, and anything else stays a scroll. */
  function pull(y: number, time: number): boolean {
    if (!gesture) return false
    if (gesture.phase === 'pressed') {
      const delta = y - gesture.startY
      if (Math.abs(delta) < DRAG_THRESHOLD) return false
      if (delta < 0) {
        gesture = null
        return false
      }
    }
    move(y, time)
    return true
  }

  return { begin, move, pull, end }
}

/**
 * Lets a phone user pull a sheet down to dismiss it, by its header or by its
 * body once the body is scrolled to the top.
 */
export function useSheetDrag(ref: RefObject<HTMLDialogElement | null>, enabled: boolean) {
  const [drag] = useState(() => sheetDrag(ref))
  const bodyRef = useRef<HTMLDivElement>(null)

  // Touch listeners, because the browser cancels pointer events once a scrollable body starts to scroll.
  useEffect(() => {
    const body = bodyRef.current
    if (!enabled || !body) return

    function onTouchStart(event: TouchEvent) {
      const touch = event.touches[0]
      if (event.touches.length !== 1 || !touch || !body) return
      if (event.target instanceof Element && event.target.closest(TEXT_CONTROLS)) return
      if (!atTop(event.target, body) || !getSelection()?.isCollapsed) return
      drag.begin(touch.clientY, event.timeStamp)
    }

    function onTouchMove(event: TouchEvent) {
      const touch = event.touches[0]
      if (!touch) return
      // A second finger, or a scroll the browser has already begun, belongs to the browser.
      if (event.touches.length !== 1 || !event.cancelable) drag.end(touch.clientY, event.timeStamp, true)
      else if (drag.pull(touch.clientY, event.timeStamp)) event.preventDefault()
    }

    function onTouchEnd(event: TouchEvent) {
      const touch = event.changedTouches[0]
      if (touch) drag.end(touch.clientY, event.timeStamp, event.type === 'touchcancel')
    }

    body.addEventListener('touchstart', onTouchStart, { passive: true })
    body.addEventListener('touchmove', onTouchMove, { passive: false })
    body.addEventListener('touchend', onTouchEnd)
    body.addEventListener('touchcancel', onTouchEnd)
    return () => {
      body.removeEventListener('touchstart', onTouchStart)
      body.removeEventListener('touchmove', onTouchMove)
      body.removeEventListener('touchend', onTouchEnd)
      body.removeEventListener('touchcancel', onTouchEnd)
    }
  }, [enabled, drag])

  if (!enabled) return { bodyRef }

  return {
    bodyRef,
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
