/**
 * The board columns a public list brings with it (`boardStates`), by project id, for a reader who
 * is not in that project (ADEV-1334). Kept apart from the loaded projects, which are the reader's
 * own and what the sidebar lists.
 */
const states = new Map<string, unknown>()
const listeners = new Set<() => void>()

export function shareListBoardStates(list: { projectId?: string | null; boardStates?: unknown } | null) {
  if (!list?.projectId || !list.boardStates) return
  states.set(list.projectId, list.boardStates)
  for (const listener of listeners) listener()
}

export function listBoardStates(projectId: string | null | undefined): unknown {
  return projectId ? states.get(projectId) : undefined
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
}
