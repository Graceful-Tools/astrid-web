/**
 * The project view (ADEV-710, web half of ADEV-709): a project opens like a list whose tasks are
 * the tasks of its lists, as a list or a board, and sorted by List it is one group per list.
 *
 * astrid-core decides it — `projectView`, `projectViewNewTask` — shared with iOS and the Mac. The
 * browser door installs itself here once it has loaded (lib/core-rules/browser-board.ts, lazy, so
 * this file imports no door). Until then `askProjectView` answers null and the board stays the
 * lane board it has always been; a list view waits for the door.
 */
import type { Task, TaskList } from '@/types/task'

/** The sort that groups by list; offered only on a project (core `project_view::LIST_SORT`). */
export const PROJECT_LIST_SORT = 'list'

export interface ProjectViewColumn {
  id: string
  name: string
  kind: string
  taskIds: string[]
}

export interface ProjectViewGroup {
  /** null for the one group of a flat view. */
  listId: string | null
  taskIds: string[]
  columns: ProjectViewColumn[]
  /** For each task, the list ids to draw as chips. */
  chips: Record<string, string[]>
}

export interface ProjectViewAnswer {
  viewMode: 'list' | 'board'
  sortBy: string | null
  grouped: boolean
  groups: ProjectViewGroup[]
  defaultListId: string | null
}

/** What a person saved of the project view (`GET …/board-rows` → `view`). */
export interface ProjectViewSaved {
  viewMode: 'list' | 'board' | null
  sortBy: string | null
  filterInLists: string | null
  defaultListId: string | null
}

export const NO_SAVED_VIEW: ProjectViewSaved = { viewMode: null, sortBy: null, filterInLists: null, defaultListId: null }

type RunJson = (request: string) => string

let door: RunJson | null = null
const listeners = new Set<() => void>()

/** Ask `runJson` (the loaded browser door) from now on; null stops asking. */
export function setProjectViewCore(runJson: RunJson | null): void {
  door = runJson
  for (const listener of listeners) listener()
}

export function projectViewCoreReady(): boolean {
  return door !== null
}

export function subscribeProjectViewCore(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function ask(request: Record<string, unknown>): unknown {
  if (!door) return null
  try {
    const reply = JSON.parse(door(JSON.stringify(request))) as { ok?: boolean; value?: unknown }
    return reply.ok === true ? (reply.value ?? null) : null
  } catch {
    return null
  }
}

export interface ProjectViewInput {
  projectId: string
  savedListIds: string[] | null
  lists: TaskList[]
  tasks: Task[]
  saved: ProjectViewSaved
  /** The project's own columns (`Project.customStates`). */
  customStates: unknown
  currentUserId?: string
  wide: boolean
  now?: Date
}

/** The view as core draws it, or null while the door cannot answer. */
export function askProjectView(input: ProjectViewInput): ProjectViewAnswer | null {
  const now = input.now ?? new Date()
  const answer = ask({
    kind: 'projectView',
    projectId: input.projectId,
    savedListIds: input.savedListIds,
    lists: input.lists,
    tasks: input.tasks,
    // The saved sort and list filter, under the names a list has them.
    view: { id: 'project-view', name: '', sortBy: input.saved.sortBy, filterInLists: input.saved.filterInLists },
    viewMode: input.saved.viewMode,
    defaultListId: input.saved.defaultListId,
    customStates: input.customStates ?? null,
    currentUserId: input.currentUserId ?? null,
    wide: input.wide,
    now: now.toISOString(),
    utcOffsetMinutes: -now.getTimezoneOffset(),
  })
  return answer as ProjectViewAnswer | null
}

/** Where a task added in the project view goes (spec rule 7); null when core cannot answer. */
export function askNewTaskListId(input: {
  projectId: string
  savedListIds: string[] | null
  lists: TaskList[]
  groupListId?: string | null
  filterInLists?: string | null
  defaultListId?: string | null
}): string | null {
  const answer = ask({
    kind: 'projectViewNewTask',
    projectId: input.projectId,
    savedListIds: input.savedListIds,
    lists: input.lists,
    groupListId: input.groupListId ?? null,
    filterInLists: input.filterInLists ?? null,
    defaultListId: input.defaultListId ?? null,
  }) as { listId?: string | null } | null
  return answer?.listId ?? null
}
