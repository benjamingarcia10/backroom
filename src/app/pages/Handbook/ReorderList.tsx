import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react'
import type { HandbookContentsResponse, HandbookEntry } from '../../../shared/api.ts'
import { api } from '../../lib/api.ts'
import { cx } from '../../lib/cx.ts'
import { failureMessage } from '../../lib/form.ts'
import { IconButton, useToast } from '../../ui/index.ts'
import { contentsQuery, refreshHandbook } from './queries.ts'
import styles from './Handbook.module.css'

/** How close to the top or bottom of the screen, in pixels, a dragged page starts scrolling it. */
const EDGE = 96
const MAX_SCROLL_PER_FRAME = 18

interface Drag {
  id: string
  pointerId: number
  from: number
  /** Where the page would land: its index among the other pages. */
  to: number
  startY: number
  startScroll: number
  lastY: number
  item: HTMLElement
  frame: number
}

function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list]
  const [item] = next.splice(from, 1)
  if (item !== undefined) next.splice(to, 0, item)
  return next
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * The handbook's pages in an order a manager can change: drag a page by its
 * handle, or use its Move up and Move down buttons. Each change saves at once.
 */
export function ReorderList({ pages }: { pages: HandbookEntry[] }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [order, setOrder] = useState(pages)
  const [target, setTarget] = useState<{ id: string; to: number } | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const list = useRef<HTMLOListElement>(null)
  const drag = useRef<Drag | null>(null)
  const before = useRef<Map<string, number> | null>(null)

  useEffect(() => {
    if (!drag.current) setOrder(pages)
  }, [pages])

  const save = useMutation({
    mutationFn: (ids: string[]) => api('/handbook/order', { method: 'PUT', body: { ids } }),
    onMutate: (ids) => {
      const byId = new Map(pages.map((page) => [page.id, page]))
      queryClient.setQueryData<HandbookContentsResponse>(contentsQuery('').queryKey, {
        pages: ids.flatMap((id) => byId.get(id) ?? []),
      })
    },
    onError: (error) => {
      setOrder(pages)
      toast({ message: failureMessage(error), tone: 'danger' })
    },
    onSettled: () => refreshHandbook(queryClient),
  })

  function rows(): HTMLElement[] {
    return list.current ? [...list.current.querySelectorAll<HTMLElement>(':scope > li')] : []
  }

  function announce(message: string) {
    setAnnouncement('')
    // A fresh message after a beat, so a screen reader reads it even when the words repeat.
    window.setTimeout(() => setAnnouncement(message), 150)
  }

  function commit(from: number, to: number) {
    const page = order[from]
    if (!page || from === to) return
    before.current = new Map(rows().map((row) => [row.dataset.id ?? '', row.getBoundingClientRect().top]))
    const next = moved(order, from, to)
    setOrder(next)
    save.mutate(next.map((item) => item.id))
    announce(`${page.title} moved to position ${to + 1} of ${next.length}.`)
  }

  // Each page glides from where it was to where it now is, instead of jumping. It runs after
  // every render and does nothing unless a move just recorded where the rows were.
  useLayoutEffect(() => {
    const previous = before.current
    before.current = null
    if (!previous || reducedMotion() || !list.current) return
    for (const row of list.current.querySelectorAll<HTMLElement>(':scope > li')) {
      const top = previous.get(row.dataset.id ?? '')
      if (top === undefined) continue
      const delta = top - row.getBoundingClientRect().top
      if (delta !== 0) {
        row.animate([{ translate: `0 ${delta}px` }, { translate: '0 0' }], { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' })
      }
    }
  })

  function follow() {
    const current = drag.current
    if (!current) return
    current.item.style.translate = `0 ${current.lastY - current.startY + window.scrollY - current.startScroll}px`
    // Layout positions of the other pages, which never move during a drag, decide the landing spot.
    const pointer = current.lastY + window.scrollY
    let to = 0
    rows().forEach((row, index) => {
      if (index === current.from) return
      const box = row.getBoundingClientRect()
      if (pointer > box.top + window.scrollY + box.height / 2) to += 1
    })
    if (to !== current.to) {
      current.to = to
      setTarget({ id: current.id, to })
    }
  }

  function autoScroll() {
    const current = drag.current
    if (!current) return
    const bottomEdge = window.innerHeight - EDGE
    const speed =
      current.lastY < EDGE
        ? -Math.min(MAX_SCROLL_PER_FRAME, (EDGE - current.lastY) / 4)
        : current.lastY > bottomEdge
          ? Math.min(MAX_SCROLL_PER_FRAME, (current.lastY - bottomEdge) / 4)
          : 0
    if (speed !== 0) {
      window.scrollBy(0, speed)
      follow()
    }
    current.frame = requestAnimationFrame(autoScroll)
  }

  function finish(keep: boolean) {
    const current = drag.current
    if (!current) return
    drag.current = null
    cancelAnimationFrame(current.frame)
    current.item.style.translate = ''
    document.documentElement.classList.remove(styles.grabbing ?? '')
    setTarget(null)
    if (keep && current.to !== current.from) commit(current.from, current.to)
    else if (!keep) announce('Reorder cancelled.')
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape' && drag.current) {
        event.preventDefault()
        finish(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  function onPointerDown(event: ReactPointerEvent<HTMLButtonElement>, id: string, index: number) {
    if (event.button !== 0 || drag.current) return
    const item = rows()[index]
    if (!item) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = {
      id,
      pointerId: event.pointerId,
      from: index,
      to: index,
      startY: event.clientY,
      startScroll: window.scrollY,
      lastY: event.clientY,
      item,
      frame: requestAnimationFrame(autoScroll),
    }
    document.documentElement.classList.add(styles.grabbing ?? '')
    setTarget({ id, to: index })
  }

  function onPointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    if (drag.current?.pointerId !== event.pointerId) return
    drag.current.lastY = event.clientY
    follow()
  }

  const others = target ? order.filter((page) => page.id !== target.id) : []
  const draggedIndex = target ? order.findIndex((page) => page.id === target.id) : -1
  const landsElsewhere = target !== null && target.to !== draggedIndex
  const markBefore = landsElsewhere ? others[target.to]?.id : undefined
  const markAfter = landsElsewhere && target.to >= others.length ? others.at(-1)?.id : undefined

  return (
    <>
      <p className={styles.reorderHint}>Drag a page by its handle, or use the arrows. Each change saves at once.</p>
      <ol ref={list} className={styles.list} aria-label="Pages, in handbook order">
        {order.map((page, index) => (
          <li
            key={page.id}
            data-id={page.id}
            className={cx(
              styles.reorderRow,
              target?.id === page.id && styles.lifted,
              markBefore === page.id && styles.dropBefore,
              markAfter === page.id && styles.dropAfter,
            )}
          >
            <button
              type="button"
              className={styles.handle}
              aria-label={`Drag to reorder ${page.title}`}
              aria-describedby="reorder-help"
              onPointerDown={(event) => onPointerDown(event, page.id, index)}
              onPointerMove={onPointerMove}
              onPointerUp={(event) => drag.current?.pointerId === event.pointerId && finish(true)}
              onPointerCancel={() => finish(false)}
              onLostPointerCapture={() => finish(true)}
            >
              <GripVertical aria-hidden="true" />
            </button>
            <span className={styles.number} aria-hidden="true">
              {index + 1}
            </span>
            <span className={styles.rowTitle}>{page.title}</span>
            <span className={styles.moves}>
              <IconButton
                label={`Move ${page.title} up`}
                size="sm"
                disabled={index === 0}
                onClick={(event) => {
                  const sibling = event.currentTarget.nextElementSibling
                  commit(index, index - 1)
                  // At the top, this button turns off, so focus moves to its partner.
                  if (index === 1 && sibling instanceof HTMLElement) sibling.focus()
                }}
              >
                <ArrowUp aria-hidden="true" />
              </IconButton>
              <IconButton
                label={`Move ${page.title} down`}
                size="sm"
                disabled={index === order.length - 1}
                onClick={(event) => {
                  const sibling = event.currentTarget.previousElementSibling
                  commit(index, index + 1)
                  if (index === order.length - 2 && sibling instanceof HTMLElement) sibling.focus()
                }}
              >
                <ArrowDown aria-hidden="true" />
              </IconButton>
            </span>
          </li>
        ))}
      </ol>
      <p id="reorder-help" className="visually-hidden">
        Drag with a mouse or a finger. With a keyboard, use the Move up and Move down buttons.
      </p>
      <output className="visually-hidden">{announcement}</output>
    </>
  )
}
