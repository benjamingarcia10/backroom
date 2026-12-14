import { useCallback, useState } from 'react'

export interface SheetState<Target> {
  open: boolean
  /** What the sheet is editing. It stays set while the sheet animates shut. */
  target: Target | null
  /** Changes on every opening. Use it as the `key` of the form inside, so each opening starts clean. */
  key: number
  show: (target: Target) => void
  hide: () => void
}

/** Opens one sheet for one of many things, such as the person or the location a row names. */
export function useSheet<Target>(): SheetState<Target> {
  const [state, setState] = useState<{ open: boolean; target: Target | null; key: number }>({
    open: false,
    target: null,
    key: 0,
  })
  const show = useCallback((target: Target) => setState((before) => ({ open: true, target, key: before.key + 1 })), [])
  const hide = useCallback(() => setState((before) => ({ ...before, open: false })), [])
  return { ...state, show, hide }
}
