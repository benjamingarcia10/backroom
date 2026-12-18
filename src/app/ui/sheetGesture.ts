/*
 * The arithmetic of pulling a sheet: how far it follows the finger, how fast
 * the finger was going when it let go, and where the sheet goes next. Offsets
 * are in pixels below the sheet's resting place, velocities in pixels per
 * second, positive downwards.
 */

export interface Sample {
  y: number
  time: number
}

/** One press on a sheet, from the finger coming down to it lifting. */
export interface SheetGesture {
  /** Where the sheet was when the finger came down, so a sheet caught mid-flight is picked up where it is. */
  origin: number
  startY: number
  /** A press becomes a drag once it has moved far enough to not be a tap. */
  phase: 'pressed' | 'dragging'
  samples: Sample[]
}

export const DRAG_THRESHOLD = 6
const VELOCITY_WINDOW = 100
/** Slower than this counts as a finger at rest, not an upward flick. */
const UPWARD_FLICK = 50

export function startGesture(y: number, time: number, origin: number): SheetGesture {
  return { origin, startY: y, phase: 'pressed', samples: [{ y, time }] }
}

export function track(gesture: SheetGesture, y: number, time: number): void {
  gesture.samples.push({ y, time })
  while (gesture.samples.length > 2 && time - gesture.samples[0]!.time > VELOCITY_WINDOW) gesture.samples.shift()
}

/**
 * The finger's speed over the last moments before `now`. A finger that held
 * still before lifting has no speed, however fast it moved earlier.
 */
export function velocityAt(samples: readonly Sample[], now: number): number {
  const recent = samples.filter((sample) => now - sample.time <= VELOCITY_WINDOW)
  const first = recent[0]
  const last = recent.at(-1)
  if (!first || !last || last.time <= first.time) return 0
  return ((last.y - first.y) / (last.time - first.time)) * 1000
}

/** The further past the edge, the less the sheet follows. A hard stop would read as frozen. */
export function rubberBand(overshoot: number, dimension: number): number {
  const constant = 0.55
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot))
}

/** Where a flick would come to rest, by the same decay a native scroll view uses. */
export function project(velocity: number): number {
  const deceleration = 0.998
  return ((velocity / 1000) * deceleration) / (1 - deceleration)
}

export function offsetAt(gesture: SheetGesture, y: number, height: number): number {
  const offset = gesture.origin + y - gesture.startY
  return offset >= 0 ? offset : rubberBand(offset, height)
}

export interface Motion {
  /** Where the sheet ends up, in pixels below rest. */
  to: number
  duration: number
  easing: string
}

export type Release = ({ kind: 'dismiss' } | { kind: 'settle' }) & Motion

/** Starts with a slope of 2, so a duration of twice distance over speed leaves at the finger's speed. */
const DISMISS_EASING = 'cubic-bezier(0.25, 0.5, 0.5, 1)'
const DISMISS_SLOPE = 2

/** Decides between closing and settling back from where a flick would carry the sheet. */
export function release(offset: number, velocity: number, height: number): Release {
  const dismiss = velocity > -UPWARD_FLICK && offset + project(velocity) > height / 2
  return dismiss ? { kind: 'dismiss', ...dismissMotion(offset, velocity, height) } : { kind: 'settle', ...settleMotion(offset, velocity) }
}

/** Carries the sheet off the bottom edge at the speed the finger left it, eased so it does not hit the edge. */
export function dismissMotion(offset: number, velocity: number, height: number): Motion {
  const remaining = Math.max(0, height - offset)
  const ideal = velocity > 0 ? (DISMISS_SLOPE * remaining * 1000) / velocity : Infinity
  return { to: height, duration: clamp(ideal, 150, 350), easing: DISMISS_EASING }
}

/**
 * Returns the sheet to rest on a critically damped spring that starts at the
 * finger's speed. The faster the finger, the stiffer the spring, so a quick
 * push home lands quickly. The curve stops at rest instead of overshooting.
 */
export function settleMotion(offset: number, velocity: number): Motion {
  if (Math.abs(offset) < 1) return { to: 0, duration: 0, easing: 'linear' }
  const stiffness = clamp(Math.abs(velocity / offset), 18, 36)
  const seconds = 7 / stiffness
  const steps = 24
  const points: string[] = []
  let arrived = false
  for (let step = 0; step <= steps; step++) {
    const t = (seconds * step) / steps
    const position = (offset + (velocity + stiffness * offset) * t) * Math.exp(-stiffness * t)
    const progress = step === steps ? 1 : 1 - position / offset
    arrived ||= progress >= 1
    points.push(String(arrived ? 1 : Math.round(progress * 10000) / 10000))
  }
  return { to: 0, duration: Math.round(seconds * 1000), easing: `linear(${points.join(', ')})` }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
