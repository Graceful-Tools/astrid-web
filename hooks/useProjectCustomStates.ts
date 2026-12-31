"use client"

/**
 * The board's custom columns, read from `Project.customStates` (task b346e377).
 *
 * WHY A FETCH RATHER THAN THE LIST PAYLOAD. The board receives `lists` and
 * nothing else — there is no client-side project state anywhere in the app.
 * The alternative was to hang the project's states off every list payload, but
 * the list include is inlined at roughly a dozen route files, so that is a
 * wide sweep of the hottest path in the app to deliver one field the board
 * alone consumes. One cached request is the smaller change.
 *
 * WHILE THE REQUEST IS IN FLIGHT this returns `undefined`, and the board
 * renders its legacy list-backed columns until the states land.
 *
 * `undefined` and `[]` are the SAME input to `getProjectBoardColumns`:
 * `parseCustomStates` returns `[]` for any non-array (lib/task-status.ts), so
 * both render the legacy row-backed columns and no stored ones. An earlier
 * version of this comment claimed `[]` would "blink the columns out on every
 * load" and that `undefined` avoided it — it does not, and there is nothing to
 * avoid. Nothing downstream distinguishes the two today; if that ever changes,
 * change it deliberately rather than relying on which one this returns.
 */

import { useEffect, useState, useSyncExternalStore } from 'react'
import { __clearLoadedProjectsCache, loadProjectsOnce, subscribeLoadedProjects, type ClientProject } from '@/lib/client-projects'
import { __clearListBoardStates, listBoardStates, loadListBoardStates, subscribeListBoardStates } from '@/lib/list-board-states'

/** Cached across mounts: switching boards must not refetch every time. */
const cache = new Map<string, unknown>()
const inflight = new Map<string, Promise<unknown>>()

/** The states of the reader's own project; undefined when it is not theirs. */
function ownStates(projects: ClientProject[], projectId: string): unknown {
  const project = projects.find(candidate => candidate.id === projectId)
  return project && (project.customStates ?? [])
}

async function fetchCustomStates(projectId: string): Promise<unknown> {
  // The same read the row pills and the task-id links use: one request per page (AWTD-1582).
  return ownStates(await loadProjectsOnce(), projectId)
}

/**
 * `listId` is a list on that board the reader can open. When the project is not theirs, its columns
 * are read from that list (ADEV-1624).
 */
export function useProjectCustomStates(projectId: string | null | undefined, listId?: string | null): unknown {
  const [states, setStates] = useState<unknown>(() =>
    projectId ? cache.get(projectId) : undefined,
  )
  // Someone outside the project is never sent it; the list brings its columns (ADEV-1334).
  const fromList = useSyncExternalStore(subscribeListBoardStates, () => listBoardStates(projectId), () => undefined)

  useEffect(() => {
    if (!projectId) {
      setStates(undefined)
      return
    }

    let active = true
    /** The projects have answered: undefined means this one is not the reader's. */
    const settle = (value: unknown) => {
      cache.set(projectId, value)
      if (!active) return
      setStates(value)
      if (value === undefined && listId) void loadListBoardStates(projectId, listId)
    }
    // A column added or renamed after this loaded (ADEV-530): the shared projects cache announces
    // it, and this hook's own copy follows.
    const unsubscribe = subscribeLoadedProjects(projects => settle(ownStates(projects, projectId)))
    const stop = () => {
      active = false
      unsubscribe()
    }

    if (cache.has(projectId)) {
      settle(cache.get(projectId))
      return stop
    }

    // Deduplicated: two boards mounting at once must not issue two requests.
    let request = inflight.get(projectId)
    if (!request) {
      request = fetchCustomStates(projectId).finally(() => inflight.delete(projectId))
      inflight.set(projectId, request)
    }

    request
      .then(settle)
      .catch(() => {
        // A failed read must not blank the board's custom columns. Staying
        // undefined keeps the legacy list-backed rendering.
        if (active) setStates(undefined)
      })

    return stop
  }, [projectId, listId])

  return states ?? fromList
}

/** Test seam: the module-level cache would otherwise leak between cases. */
export function __clearProjectCustomStatesCache() {
  cache.clear()
  inflight.clear()
  __clearLoadedProjectsCache()
  __clearListBoardStates()
}
