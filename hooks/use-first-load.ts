"use client"

/**
 * What a list or board has to show: loading, failed, empty, filtered or ready (ADEV-1472). Every
 * surface asks `useSurfaceState`; none works it out for itself.
 *
 * Beneath it: whether this person's tasks have loaded since the app opened (ADEV-1328). The loader
 * (hooks/task-manager/useTaskListState.ts) writes it, so no surface has to pass it down: an empty
 * list means "nothing to do" only once it is `ready`.
 *
 * A public list the person does not belong to is read by its own request, so it has its own answer,
 * kept under its id; the account's is under '' (ADEV-1330). A search is its own read too.
 */
import { useSyncExternalStore } from 'react'
import { foreignListIdFor } from '@/lib/task-list-scope'
import type { TaskList } from '@/types/task'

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

const SEARCH = 'search:'
/** Where a search's answer is kept. */
export const searchReadId = (query: string) => SEARCH + query

/** A list once read stays `ready`: a later failed refresh does not take back what the screen knows. */
export function setFirstLoad(phase: FirstLoadPhase, retry: () => void, readId = '') {
  const was = loads.get(readId)
  const isList = readId && !readId.startsWith(SEARCH)
  if (was && ((was.phase === phase && was.retry === retry) || (isList && was.phase === 'ready'))) return
  loads.set(readId, { phase, retry })
  for (const listener of listeners) listener()
}

/** Another account starts over: nothing has loaded for it. */
export const forgetLoads = () => loads.clear()

/** Forget one read, whose answer is no longer held. */
export const forgetLoad = (readId: string) => loads.delete(readId)

/** A full sync drops the rows of every public list but the open one, so their reads no longer hold. */
export function forgetOtherLists(openListId: string | null) {
  for (const id of [...loads.keys()]) {
    if (id && id !== openListId && !id.startsWith(SEARCH)) loads.delete(id)
  }
}

/** Whether `listId`'s own read has answered, so the screen already holds its tasks. */
export const hasLoaded = (listId: string) => loads.get(listId)?.phase === 'ready'

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The account's load, or that of `readId` when the tasks come by their own read. */
function useFirstLoad(readId: string): FirstLoad {
  return useSyncExternalStore(
    subscribe,
    () => (readId ? loads.get(readId) ?? LOADING : loads.get('') ?? READY),
    () => LOADING,
  )
}

/** `empty`: there are no tasks. `filtered`: the filters or the search hide them all. `ready`: draw them. */
export type SurfaceState = 'loading' | 'failed' | 'empty' | 'filtered' | 'ready'

export interface Surface {
  state: SurfaceState
  /** Repeats the read that failed. */
  retry: () => void
}

interface SurfaceSource {
  /** The list on screen. Leave out for a project, whose tasks are the account's. */
  listId?: string | null
  /** The viewer's own lists: a list that is not among them comes by its own read. */
  lists?: TaskList[]
  /** What is being searched for, if anything. A search looks through the account's tasks. */
  search?: string
  /** Whether there is a task to draw. Tasks already on screen stay there, whatever a read says. */
  hasTasks: boolean
  /** Whether there are tasks here that a filter hides. A filter on a list with none hides nothing (ADEV-1519). */
  filtered?: boolean
}

export function useSurfaceState({ listId, lists = [], search, hasTasks, filtered }: SurfaceSource): Surface {
  const tasksId = search || !listId ? '' : foreignListIdFor(listId, lists) ?? ''
  const searchId = search ? searchReadId(search) : tasksId
  const tasks = useFirstLoad(tasksId)
  const found = useFirstLoad(searchId)
  // A search finds nothing until the tasks it looks through have loaded, so their answer comes first.
  const [load, readId] = tasks.phase === 'ready' ? [found, searchId] : [tasks, tasksId]
  const retry = () => {
    setFirstLoad('loading', load.retry, readId)
    load.retry()
  }
  if (hasTasks) return { state: 'ready', retry }
  if (load.phase !== 'ready') return { state: load.phase, retry }
  return { state: search || filtered ? 'filtered' : 'empty', retry }
}
