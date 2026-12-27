"use client"

/**
 * Whether this person's tasks have loaded since the app opened (ADEV-1328).
 *
 * The loader (hooks/task-manager/useTaskListState.ts) writes it and the shared empty states read
 * it, so no surface has to pass it down: an empty list means "nothing to do" only once it is `ready`.
 */
import { useSyncExternalStore } from 'react'

export type FirstLoadPhase = 'loading' | 'failed' | 'ready'

interface FirstLoad {
  phase: FirstLoadPhase
  /** Load again; what Retry does. */
  retry: () => void
}

const listeners = new Set<() => void>()
const SERVER: FirstLoad = { phase: 'loading', retry: () => {} }
// `ready` until a loader says otherwise: an empty state with no loader above it has nothing to wait for.
let current: FirstLoad = { phase: 'ready', retry: () => {} }

export function setFirstLoad(phase: FirstLoadPhase, retry: () => void) {
  if (current.phase === phase && current.retry === retry) return
  current = { phase, retry }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useFirstLoad(): FirstLoad {
  return useSyncExternalStore(subscribe, () => current, () => SERVER)
}
