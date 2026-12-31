/**
 * The board columns a list brings with it (`boardStates`), by project id, for a reader who is not in
 * that project (ADEV-1334, ADEV-1624). Kept apart from the loaded projects, which are the reader's
 * own and what the sidebar lists.
 */
import { apiGet } from '@/lib/api'
import { unwrapList } from '@/lib/v1-response'

type ListWithBoardStates = { id?: string; projectId?: string | null; boardStates?: unknown }

const states = new Map<string, unknown>()
const listeners = new Set<() => void>()
const inflight = new Map<string, Promise<void>>()

export function shareListBoardStates(list: ListWithBoardStates | null) {
  if (!list?.projectId || !list.boardStates) return
  states.set(list.projectId, list.boardStates)
  for (const listener of listeners) listener()
}

export function listBoardStates(projectId: string | null | undefined): unknown {
  return projectId ? states.get(projectId) : undefined
}

/**
 * Read a board's columns from one of its lists, unless a list has already brought them. The list
 * collection does not carry them, and opening a list from the sidebar loads no page (ADEV-1624).
 * A failed read is not kept, so the next caller asks again.
 */
export function loadListBoardStates(projectId: string, listId: string): Promise<void> {
  if (states.has(projectId)) return Promise.resolve()
  let request = inflight.get(projectId)
  if (!request) {
    request = apiGet(`/api/v1/lists/${encodeURIComponent(listId)}`)
      .then(async response => shareListBoardStates(unwrapList<ListWithBoardStates>(await response.json())))
      .catch(() => {})
      .finally(() => inflight.delete(projectId))
    inflight.set(projectId, request)
  }
  return request
}

export function subscribeListBoardStates(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Test seam: the module-level map would otherwise leak between cases. */
export function __clearListBoardStates() {
  states.clear()
  inflight.clear()
}
