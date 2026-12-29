/**
 * Server side of the multi-list project board's row choice (AWTD-1660): which
 * lists one person's board for one project shows, saved in `ProjectBoardView`
 * so it follows them across devices.
 *
 * Who may read or save it is decided by rules that already exist:
 *   - the project: its owner or a member (`authorizeProjectAttach`), the same
 *     people `GET /api/v1/projects` lists it for;
 *   - each list: one the person can see (`listVisibilityWhere`), so a board can
 *     never become a way to read a list they are not on.
 * The route runs `projectModeGate` before either.
 */
import { prisma } from '@/lib/prisma'
import { listVisibilityWhere } from '@/lib/list-permissions'
import { authorizeProjectAttach } from '@/lib/projects-service'
import { PROJECT_BOARD_MAX_ROWS } from '@/lib/project-board-rows'

export type BoardViewRefusal =
  | { error: 'not_found' }
  | { error: 'forbidden' }
  | { error: 'unreadable'; listIds: string[] }

/** Of `listIds`, the ones this person can see, in the order asked. */
async function visibleListIds(userId: string, listIds: string[]): Promise<string[]> {
  if (listIds.length === 0) return []
  const rows = await prisma.taskList.findMany({
    where: { AND: [{ id: { in: listIds } }, listVisibilityWhere(userId, { includePublic: false })] },
    select: { id: true },
  })
  const visible = new Set(rows.map(row => row.id))
  return listIds.filter(id => visible.has(id))
}

/** The project view's modes (ADEV-735, core `project_view`). */
export const PROJECT_VIEW_MODES = ['list', 'board'] as const

/**
 * The orders a project view may save: a list's own (lib/task-sort.ts) plus `list`, which groups
 * the view by list. Core reads `list` as "not a column sort"; a flat view orders it as auto.
 */
export const PROJECT_VIEW_SORTS = ['auto', 'priority', 'when', 'completedAt', 'manual', 'createdAt', 'policy', 'list'] as const

/** The filter values are the strings `UserListViewPreference` stores; this bounds their size. */
const MAX_FILTER_LENGTH = 500

/** Filter columns, named as on `UserListViewPreference`. */
export const PROJECT_VIEW_FILTER_FIELDS = [
  'filterPriority',
  'filterAssignee',
  'filterDueDate',
  'filterCompletion',
  'filterRepeating',
  'filterAssignedBy',
  'filterInLists',
] as const

export type ProjectViewFilterField = (typeof PROJECT_VIEW_FILTER_FIELDS)[number]

/** What the person saved of the project view. Null = nothing saved, the platform's default. */
export interface ProjectViewSettings {
  viewMode: (typeof PROJECT_VIEW_MODES)[number] | null
  sortBy: string | null
  filterPriority: string | null
  filterAssignee: string | null
  filterDueDate: string | null
  filterCompletion: string | null
  filterRepeating: string | null
  filterAssignedBy: string | null
  filterInLists: string | null
  defaultListId: string | null
}

/** A partial write: a key left out stays as saved, `null` clears it. */
export type ProjectViewPatch = Partial<ProjectViewSettings>

const EMPTY_VIEW: ProjectViewSettings = {
  viewMode: null,
  sortBy: null,
  filterPriority: null,
  filterAssignee: null,
  filterDueDate: null,
  filterCompletion: null,
  filterRepeating: null,
  filterAssignedBy: null,
  filterInLists: null,
  defaultListId: null,
}

const VIEW_COLUMNS = Object.fromEntries(Object.keys(EMPTY_VIEW).map(key => [key, true])) as Record<keyof ProjectViewSettings, true>

/**
 * Validate the view fields of a request body. `{ patch }` holds only the keys the body carried;
 * `{ error }` names the first bad one. A body with none yields an empty patch.
 */
export function parseProjectViewPatch(body: unknown): { patch: ProjectViewPatch } | { error: string } {
  const source = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const patch: Record<string, string | null> = {}
  for (const key of Object.keys(EMPTY_VIEW) as (keyof ProjectViewSettings)[]) {
    if (!(key in source) || source[key] === undefined) continue
    const value = source[key]
    if (value !== null && typeof value !== 'string') return { error: `${key} must be a string or null` }
    if (value !== null && (value.length === 0 || value.length > MAX_FILTER_LENGTH)) {
      return { error: `${key} must be 1-${MAX_FILTER_LENGTH} characters, or null` }
    }
    if (key === 'viewMode' && value !== null && !(PROJECT_VIEW_MODES as readonly string[]).includes(value)) {
      return { error: `viewMode must be one of ${PROJECT_VIEW_MODES.join(', ')}` }
    }
    if (key === 'sortBy' && value !== null && !(PROJECT_VIEW_SORTS as readonly string[]).includes(value)) {
      return { error: `sortBy must be one of ${PROJECT_VIEW_SORTS.join(', ')}` }
    }
    patch[key] = value
  }
  return { patch: patch as ProjectViewPatch }
}

/**
 * The rows the person chose, or null when they never chose any. A row saved for the view alone holds
 * no lists, which must not read as "removed every list" (ADEV-1442). A row older than `rowsSaved`
 * cannot say which it was when it is empty, so it reads as never chosen: the lists come back.
 */
function chosenRows(saved: { listIds: string[]; rowsSaved?: boolean | null }): string[] | null {
  return (saved.rowsSaved ?? saved.listIds.length > 0) ? saved.listIds : null
}

/**
 * The saved rows and view, minus any list the person can no longer see. `listIds` is `null` when
 * nothing has been saved, which the client draws as the project's own lists.
 */
export async function readProjectBoardRows(
  userId: string,
  projectId: string,
): Promise<BoardViewRefusal | { listIds: string[] | null; view: ProjectViewSettings }> {
  const access = await authorizeProjectAttach(projectId, userId)
  if ('error' in access) return access

  const saved = await prisma.projectBoardView.findUnique({
    where: { userId_projectId: { userId, projectId } },
    select: { listIds: true, rowsSaved: true, ...VIEW_COLUMNS },
  })
  if (!saved) return { listIds: null, view: { ...EMPTY_VIEW } }

  const view: ProjectViewSettings = { ...EMPTY_VIEW }
  for (const key of Object.keys(EMPTY_VIEW) as (keyof ProjectViewSettings)[]) {
    ;(view as unknown as Record<string, unknown>)[key] = (saved as Record<string, unknown>)[key] ?? null
  }
  // A default list the person can no longer see reads as none, as a hidden row does.
  if (view.defaultListId) view.defaultListId = (await visibleListIds(userId, [view.defaultListId]))[0] ?? null
  const chosen = chosenRows(saved)
  return { listIds: chosen && await visibleListIds(userId, chosen), view }
}

/**
 * Validate a request body's `listIds`: an array of at most
 * PROJECT_BOARD_MAX_ROWS non-empty strings, de-duplicated in order. Null when
 * it is not that.
 */
export function parseBoardRowListIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > PROJECT_BOARD_MAX_ROWS) return null
  if (!value.every(id => typeof id === 'string' && id.length > 0)) return null
  return Array.from(new Set(value as string[]))
}

/**
 * Save the rows and/or the view. Either part may be left out and stays as saved. Refuses the whole
 * write if any list (a row, or the default list) is not visible to the person.
 */
export async function saveProjectBoardRows(
  userId: string,
  projectId: string,
  listIds: string[] | undefined,
  view: ProjectViewPatch = {},
): Promise<BoardViewRefusal | { listIds: string[] | null; view: ProjectViewSettings }> {
  const access = await authorizeProjectAttach(projectId, userId)
  if ('error' in access) return access

  const asked = [...(listIds ?? []), ...(view.defaultListId ? [view.defaultListId] : [])]
  const visible = new Set(await visibleListIds(userId, asked))
  const unreadable = asked.filter(id => !visible.has(id))
  if (unreadable.length > 0) return { error: 'unreadable', listIds: unreadable }

  const data = { ...(listIds === undefined ? {} : { listIds, rowsSaved: true }), ...view }
  const saved = await prisma.projectBoardView.upsert({
    where: { userId_projectId: { userId, projectId } },
    create: { userId, projectId, rowsSaved: false, ...data },
    update: data,
    select: { listIds: true, rowsSaved: true, ...VIEW_COLUMNS },
  })
  const savedView: ProjectViewSettings = { ...EMPTY_VIEW }
  for (const key of Object.keys(EMPTY_VIEW) as (keyof ProjectViewSettings)[]) {
    ;(savedView as unknown as Record<string, unknown>)[key] = (saved as Record<string, unknown>)[key] ?? null
  }
  return { listIds: chosenRows(saved), view: savedView }
}
