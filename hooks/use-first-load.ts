"use client"

/**
 * Whether this person's tasks have loaded since the app opened (ADEV-1328).
 *
 * The loader (hooks/task-manager/useTaskListState.ts) writes it and the shared empty states read
 * it, so no surface has to pass it down: an empty list means "nothing to do" only once it is `ready`.
 *
 * A public list the person does not belong to is read by its own request, so while one is on screen
 * that read answers instead of the account's (ADEV-1330).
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
let account: FirstLoad = { phase: 'ready', retry: () => {} }
let viewedList: FirstLoad | null = null

const current = () => viewedList ?? account

function notify() {
  for (const listener of listeners) listener()
}

export function setFirstLoad(phase: FirstLoadPhase, retry: () => void) {
  if (account.phase === phase && account.retry === retry) return
  account = { phase, retry }
  notify()
}

/** The viewed list's own read, or null when its tasks come with the account's. */
export function setViewedListLoad(load: FirstLoad | null) {
  if (viewedList === load) return
  viewedList = load
  notify()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useFirstLoad(): FirstLoad {
  return useSyncExternalStore(subscribe, current, () => SERVER)
}
