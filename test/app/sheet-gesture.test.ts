import { describe, expect, it } from 'vitest'
import { dismissMotion, offsetAt, release, settleMotion, startGesture, track, velocityAt } from '../../src/app/ui/sheetGesture.ts'

const HEIGHT = 400

/** Positions of the curve a WAAPI `linear()` easing describes, as progress from 0 to 1. */
function curve(easing: string): number[] {
  return easing.slice('linear('.length, -1).split(', ').map(Number)
}

describe('finger speed at release', () => {
  it('measures a steady drag', () => {
    const gesture = startGesture(100, 0, 0)
    for (let time = 16; time <= 160; time += 16) track(gesture, 100 + time, time)
    expect(velocityAt(gesture.samples, 160)).toBeCloseTo(1000, 0)
  })

  it('is zero for a finger that held still before lifting', () => {
    const gesture = startGesture(100, 0, 0)
    for (let time = 10; time <= 50; time += 10) track(gesture, 100 + time * 4, time)
    track(gesture, 300, 400)
    expect(velocityAt(gesture.samples, 400)).toBe(0)
  })
})

describe('release', () => {
  it('settles back a sheet dropped short of halfway with no speed', () => {
    expect(release(HEIGHT * 0.4, 0, HEIGHT).kind).toBe('settle')
  })

  it('dismisses a sheet dropped past halfway with no speed', () => {
    expect(release(HEIGHT * 0.6, 0, HEIGHT).kind).toBe('dismiss')
  })

  it('dismisses a short fast flick down', () => {
    expect(release(40, 1500, HEIGHT).kind).toBe('dismiss')
  })

  it('never dismisses an upward flick, even from far down', () => {
    expect(release(HEIGHT * 0.9, -300, HEIGHT).kind).toBe('settle')
  })
})

describe('dismiss motion', () => {
  it('leaves at the finger speed when that fits the time limits', () => {
    const motion = dismissMotion(100, 2000, HEIGHT)
    // The curve starts at slope 2, so 300px at 2000px/s takes 2 × 150ms.
    expect(motion.duration).toBeCloseTo(300)
    expect(motion.to).toBe(HEIGHT)
  })

  it('is quicker for a faster flick and stays within 150 to 350ms', () => {
    const slow = dismissMotion(100, 1000, HEIGHT).duration
    const fast = dismissMotion(100, 3000, HEIGHT).duration
    expect(fast).toBeLessThan(slow)
    for (const velocity of [0, 50, 100_000]) {
      const { duration } = dismissMotion(100, velocity, HEIGHT)
      expect(duration).toBeGreaterThanOrEqual(150)
      expect(duration).toBeLessThanOrEqual(350)
    }
  })
})

describe('settle motion', () => {
  it('returns to rest without passing it', () => {
    for (const velocity of [0, -3000, 800]) {
      const points = curve(settleMotion(150, velocity).easing)
      expect(points.at(-1)).toBe(1)
      expect(Math.max(...points)).toBeLessThanOrEqual(1)
    }
  })

  it('is quicker after a fast push home than after a slow drop', () => {
    expect(settleMotion(150, -3000).duration).toBeLessThan(settleMotion(150, 0).duration)
  })

  it('starts moving the way the finger was moving', () => {
    const [, second] = curve(settleMotion(150, 900).easing)
    // Still going down at release, so the sheet first dips further before it turns back.
    expect(second).toBeLessThan(0)
  })
})

describe('drag offset', () => {
  it('follows the finger one to one going down and resists going up', () => {
    const gesture = startGesture(200, 0, 0)
    expect(offsetAt(gesture, 260, HEIGHT)).toBe(60)
    const up = offsetAt(gesture, 140, HEIGHT)
    expect(up).toBeLessThan(0)
    expect(up).toBeGreaterThan(-60)
  })

  it('picks a moving sheet up where it is', () => {
    expect(offsetAt(startGesture(200, 0, 120), 210, HEIGHT)).toBe(130)
  })
})
