"use client"

/**
 * Whether this person's tasks have loaded since the app opened (ADEV-1328).
 *
 * The loader (hooks/task-manager/useTaskListState.ts) writes it and the shared empty states read
 * it, so no surface has to pass it down: an empty list means "nothing to do" only once it is `ready`.
 *
 * A public list the person does not belong to is read by its own request, so it has its own answer,
 * kept under its id; the account's is under '' (ADEV-1330).
 */
import { useSyncExternalStore } from 'react'

export type FirstLoadPhase = 'loading' | 'failed' | 'ready'

interface FirstLoad {
  phase: FirstLoadPhase
  /** Load again; what Retry does. */
  retry: () => void
}

const listeners = new Set<() => void>()
const LOADING: FirstLoad = { phase: 'loading', retry: () => {} }
// `ready` until a loader says otherwise: an empty state with no loader above it has nothing to wait for.
const READY: FirstLoad = { phase: 'ready', retry: () => {} }
const loads = new Map<string, FirstLoad>()

/** A list once read stays `ready`: a later failed refresh does not take back what the screen knows. */
export function setFirstLoad(phase: FirstLoadPhase, retry: () => void, listId = '') {
  const was = loads.get(listId)
  if (was && ((was.phase === phase && was.retry === retry) || (listId && was.phase === 'ready'))) return
  loads.set(listId, { phase, retry })
  for (const listener of listeners) listener()
}

/** Another account starts over: nothing has loaded for it. */
export const forgetLoads = () => loads.clear()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The account's load, or that of `listId` when its tasks come by their own read. */
export function useFirstLoad(listId?: string | null): FirstLoad {
  return useSyncExternalStore(
    subscribe,
    () => (listId ? loads.get(listId) ?? LOADING : loads.get('') ?? READY),
    () => LOADING,
  )
}
