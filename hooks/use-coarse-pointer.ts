import { useSyncExternalStore } from 'react'

const COARSE = '(pointer: coarse)'

const isCoarseNow = () => typeof window !== 'undefined' && !!window.matchMedia?.(COARSE)?.matches

function subscribeCoarse(notify: () => void) {
  const mql = typeof window !== 'undefined' ? window.matchMedia?.(COARSE) : undefined
  mql?.addEventListener?.('change', notify)
  return () => mql?.removeEventListener?.('change', notify)
}

/**
 * Whether the primary pointer is a finger, as `@media (pointer: coarse)` decides it in
 * components.css. The one subscription every surface shares (ADEV-1020, W20); a
 * server render and the first client render both read false.
 */
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(subscribeCoarse, isCoarseNow, () => false)
}
