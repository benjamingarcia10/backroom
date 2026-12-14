import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { GripVertical } from 'lucide-react'
import { cx } from '../lib/cx.ts'
import styles from './ReorderList.module.css'

export interface ReorderListProps<Item> {
  items: readonly Item[]
  getKey: (item: Item) => string
  /** Names an item for its handle and for what a screen reader hears as it moves. */
  getName: (item: Item, index: number) => string
  onReorder: (items: Item[]) => void
  /** The row's own content. The handle comes before it. */
  renderItem: (item: Item, index: number) => ReactNode
  /** Names the list for a screen reader. */
  label: string
}

interface Drag {
  key: string
  from: number
  pointerId: number
  startY: number
  offset: number
  /** The gap the item would land in: 0 is before the first row, `items.length` after the last. */
  gap: number
}

function moved<Item>(items: readonly Item[], from: number, to: number): Item[] {
  const next = [...items]
  const [item] = next.splice(from, 1)
  if (item !== undefined) next.splice(to, 0, item)
  return next
}

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * A list a person puts in order. Drag a row by its handle with a mouse, pen or
 * finger. With a keyboard, focus the handle, press Space to pick the row up,
 * move it with the arrow keys, and press Space to drop it or Escape to put it
 * back. Rows glide to their new places unless the person asked for less motion.
 */
export function ReorderList<Item>({ items, getKey, getName, onReorder, renderItem, label }: ReorderListProps<Item>) {
  const hintId = useId()
  const list = useRef<HTMLOListElement>(null)
  const rows = useRef(new Map<string, HTMLLIElement>())
  const handles = useRef(new Map<string, HTMLButtonElement>())
  const before = useRef(new Map<string, number>())
  const refocus = useRef<string | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [grabbed, setGrabbed] = useState<{ key: string; original: Item[] } | null>(null)
  const [announcement, setAnnouncement] = useState('')

  const announce = (message: string) => {
    setAnnouncement('')
    requestAnimationFrame(() => setAnnouncement(message))
  }

  function commit(next: Item[]) {
    before.current = new Map([...rows.current].map(([key, row]) => [key, row.getBoundingClientRect().top]))
    onReorder(next)
  }

  // After a move, each row starts where it was and glides to where it now is. Renders with no move find nothing recorded.
  useLayoutEffect(() => {
    const previous = before.current
    before.current = new Map()
    if (refocus.current) {
      handles.current.get(refocus.current)?.focus({ preventScroll: true })
      refocus.current = null
    }
    if (previous.size === 0 || reducedMotion()) return
    for (const [key, row] of rows.current) {
      const top = previous.get(key)
      if (top === undefined) continue
      const delta = top - row.getBoundingClientRect().top
      if (Math.abs(delta) < 1) continue
      row.animate([{ translate: `0 ${delta}px` }, { translate: '0 0' }], { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' })
    }
  })

  /** The gap under the pointer, from the rows' layout midpoints, which a running animation does not move. */
  function gapAt(clientY: number): number {
    const box = list.current?.getBoundingClientRect()
    if (!box) return 0
    const y = clientY - box.top
    const ordered = items.map((item) => rows.current.get(getKey(item)))
    const index = ordered.findIndex((row) => row && row.offsetTop + row.offsetHeight / 2 > y)
    return index === -1 ? items.length : index
  }

  function onPointerDown(event: PointerEvent<HTMLButtonElement>, key: string, from: number) {
    if (event.button !== 0 || drag) return
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag({ key, from, pointerId: event.pointerId, startY: event.clientY, offset: 0, gap: from })
  }

  function onPointerMove(event: PointerEvent<HTMLButtonElement>) {
    if (!drag || event.pointerId !== drag.pointerId) return
    setDrag({ ...drag, offset: event.clientY - drag.startY, gap: gapAt(event.clientY) })
  }

  function onPointerUp(event: PointerEvent<HTMLButtonElement>) {
    if (!drag || event.pointerId !== drag.pointerId) return
    const to = drag.gap > drag.from ? drag.gap - 1 : drag.gap
    setDrag(null)
    if (to !== drag.from) {
      commit(moved(items, drag.from, to))
      announce(`${getName(items[drag.from] as Item, drag.from)} moved to position ${to + 1} of ${items.length}.`)
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, key: string, index: number) {
    const name = getName(items[index] as Item, index)
    if (event.key === 'Escape' && drag) {
      setDrag(null)
      return
    }
    if (!grabbed) {
      if (event.key !== ' ' && event.key !== 'Enter') return
      event.preventDefault()
      setGrabbed({ key, original: [...items] })
      announce(`${name} picked up, position ${index + 1} of ${items.length}. Arrow keys move it, Space drops it, Escape puts it back.`)
      return
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      const to = index + (event.key === 'ArrowUp' ? -1 : 1)
      if (to < 0 || to >= items.length) return
      refocus.current = key
      commit(moved(items, index, to))
      announce(`${name}, position ${to + 1} of ${items.length}.`)
    } else if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault()
      setGrabbed(null)
      announce(`${name} dropped at position ${index + 1} of ${items.length}.`)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      refocus.current = key
      commit(grabbed.original)
      setGrabbed(null)
      announce(`Move cancelled. ${name} is back where it was.`)
    }
  }

  const noOp = drag && (drag.gap === drag.from || drag.gap === drag.from + 1)

  return (
    <>
      <ol ref={list} className={cx(styles.list, drag && styles.dragging)} aria-label={label}>
        {items.map((item, index) => {
          const key = getKey(item)
          const lifted = drag?.key === key
          const name = getName(item, index)
          return (
            <li
              key={key}
              ref={(element) => {
                if (element) rows.current.set(key, element)
                else rows.current.delete(key)
              }}
              className={cx(styles.row, lifted && styles.lifted, grabbed?.key === key && styles.grabbed)}
              style={lifted ? { translate: `0 ${drag.offset}px` } : undefined}
              data-drop={!noOp && drag?.gap === index ? 'before' : !noOp && drag?.gap === items.length && index === items.length - 1 ? 'after' : undefined}
            >
              <button
                type="button"
                ref={(element) => {
                  if (element) handles.current.set(key, element)
                  else handles.current.delete(key)
                }}
                className={styles.handle}
                aria-label={`Move ${name}, position ${index + 1} of ${items.length}`}
                aria-describedby={hintId}
                aria-pressed={grabbed?.key === key}
                onPointerDown={(event) => onPointerDown(event, key, index)}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={() => setDrag(null)}
                onLostPointerCapture={() => setDrag((current) => (current?.key === key ? null : current))}
                onKeyDown={(event) => onKeyDown(event, key, index)}
                onBlur={() => {
                  // A keyboard move puts focus back on the handle; only a real move away drops the row.
                  if (grabbed?.key === key && refocus.current !== key) setGrabbed(null)
                }}
              >
                <GripVertical aria-hidden="true" />
              </button>
              <div className={styles.content}>{renderItem(item, index)}</div>
            </li>
          )
        })}
      </ol>
      <p id={hintId} className="visually-hidden">
        Press Space to pick up, the arrow keys to move, and Space again to drop.
      </p>
      <p className="visually-hidden" aria-live="polite">
        {announcement}
      </p>
    </>
  )
}
