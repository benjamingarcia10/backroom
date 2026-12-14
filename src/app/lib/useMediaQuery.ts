import { useCallback, useSyncExternalStore } from 'react'

/** True while the media query matches. Use it to render one of two layouts, not to restyle one. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = matchMedia(query)
      list.addEventListener('change', onChange)
      return () => list.removeEventListener('change', onChange)
    },
    [query],
  )
  return useSyncExternalStore(subscribe, () => matchMedia(query).matches)
}

/** The shell's own breakpoint: a sidebar and wide layouts from 900px. */
export const LAPTOP = '(min-width: 900px)'
