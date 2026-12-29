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

/** Each filter's value for "not filtering": what an unset one shows as (core `rows::filter_picks`). */
export const PROJECT_VIEW_NO_FILTER = {
  filterCompletion: 'default',
  filterPriority: 'all',
  filterDueDate: 'all',
  filterAssignee: 'all',
  filterAssignedBy: 'all',
  filterRepeating: 'all',
  filterInLists: 'dont_filter',
} as const

export type ProjectViewFilterKey = keyof typeof PROJECT_VIEW_NO_FILTER

export const PROJECT_VIEW_FILTER_KEYS = Object.keys(PROJECT_VIEW_NO_FILTER) as ProjectViewFilterKey[]

/** What a person saved of the project view (`GET …/board-rows` → `view`); null = nothing saved. */
export interface ProjectViewSaved extends Record<ProjectViewFilterKey, string | null> {
  viewMode: 'list' | 'board' | null
  sortBy: string | null
  defaultListId: string | null
}

export const NO_SAVED_VIEW: ProjectViewSaved = {
  viewMode: null,
  sortBy: null,
  filterCompletion: null,
  filterPriority: null,
  filterDueDate: null,
  filterAssignee: null,
  filterAssignedBy: null,
  filterRepeating: null,
  filterInLists: null,
  defaultListId: null,
}

/** Whether any filter narrows the view: what the funnel's dot says. The sort is not a filter. */
export function projectViewIsFiltered(view: ProjectViewSaved): boolean {
  return PROJECT_VIEW_FILTER_KEYS.some(key => Boolean(view[key]) && view[key] !== PROJECT_VIEW_NO_FILTER[key])
}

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
    // null when nothing is saved: the default order is core's (ADEV-1279).
    savedListIds: input.savedListIds,
    lists: input.lists,
    tasks: input.tasks,
    // The saved sort and filters, under the names a list has them.
    view: {
      id: 'project-view',
      name: '',
      sortBy: input.saved.sortBy,
      ...Object.fromEntries(PROJECT_VIEW_FILTER_KEYS.map(key => [key, input.saved[key]])),
    },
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

/**
 * The flat list while core cannot answer (ADEV-822): every open task of the project's lists, once,
 * in the order given, with the lists it is in as chips, the project's lists first in their order.
 * Only the given lists are named, so a list the viewer cannot see never is.
 *
 * Without it the list view drew nothing until the browser door loaded, and nothing at all where it
 * never does: an empty page under the project's header (Jon's screenshot on ADEV-822). Core's
 * answer replaces it as soon as the door is there.
 */
export function projectViewFallback(rowIds: readonly string[], lists: readonly TaskList[], tasks: readonly Task[]): ProjectViewGroup[] {
  const rank = new Map(rowIds.map((id, index) => [id, index]))
  const visible = new Set(lists.map(list => list.id))
  const group: ProjectViewGroup = { listId: null, taskIds: [], columns: [], chips: {} }
  for (const task of tasks) {
    const ids = (task.lists ?? []).map(list => list?.id).filter((id): id is string => Boolean(id))
    if (task.completed || !ids.some(id => rank.has(id))) continue
    group.taskIds.push(task.id)
    group.chips[task.id] = ids
      .filter(id => visible.has(id))
      .map((id, index) => ({ id, order: rank.get(id) ?? rowIds.length + index }))
      .sort((a, b) => a.order - b.order)
      .map(entry => entry.id)
  }
  return [group]
}

/**
 * Where a task added in the project view goes (spec rule 7), and the quick-add sheet's List row
 * (ADEV-930, core `project_view::new_task`; iOS ADEV-927 is the design): `choices` are the
 * project's lists in row order, `offersPicker` whether the row is drawn, `listId` the list the
 * task joins — the person's pick while it is one of the choices, never over a group.
 */
export interface ProjectNewTask {
  listId: string | null
  choices: string[]
  offersPicker: boolean
}

/** Core's {@link ProjectNewTask}; null when core cannot answer. */
export function askNewTask(input: {
  projectId: string
  savedListIds: string[] | null
  lists: TaskList[]
  groupListId?: string | null
  pickedListId?: string | null
  filterInLists?: string | null
  defaultListId?: string | null
}): ProjectNewTask | null {
  const answer = ask({
    kind: 'projectViewNewTask',
    projectId: input.projectId,
    savedListIds: input.savedListIds,
    lists: input.lists,
    groupListId: input.groupListId ?? null,
    pickedListId: input.pickedListId ?? null,
    filterInLists: input.filterInLists ?? null,
    defaultListId: input.defaultListId ?? null,
  }) as Partial<ProjectNewTask> | null
  if (!answer) return null
  return { listId: answer.listId ?? null, choices: answer.choices ?? [], offersPicker: answer.offersPicker ?? false }
}

/**
 * Before the door has loaded: the default list, and the project's lists as the choices. A pick is
 * honoured only while it is one of them, as core does.
 */
export function newTaskFallback(rowIds: readonly string[], pickedListId: string | null, defaultListId: string | null): ProjectNewTask {
  const listId = pickedListId && rowIds.includes(pickedListId) ? pickedListId : defaultListId
  return { listId, choices: [...rowIds], offersPicker: rowIds.length > 1 }
}
