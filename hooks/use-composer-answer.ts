"use client"

/**
 * Core's `composer` answer for a surface, and whether this person may add a task there. The add box
 * draws from it, and an empty list or project says whether to add one from it (ADEV-1534), so the
 * two cannot disagree.
 */
import { useLoadedProjects } from "@/hooks/use-loaded-projects"
import { askComposer, type CoreComposer, type CoreWidthClass } from "@/lib/composer-core"
import type { QuickAddListPicker } from "@/lib/quick-add"
import type { ComposerSurface } from "@/lib/task-composer"
import type { TaskList } from "@/types/task"

interface ComposerPlace {
  surface: ComposerSurface
  /** The list on screen, or the one a project's new task joins. */
  listId?: string | null
  lists: TaskList[]
  /** The list on screen when `lists` may not hold it (a followed public list). */
  openList?: TaskList | null
  /** A project's List row; with one list there is none. */
  listPicker?: QuickAddListPicker
  statusRole?: string
  userId?: string | null
  /** Decides the layout, never who may add. */
  widthClass?: CoreWidthClass
}

export function useComposerAnswer({
  surface, listId, lists, openList, listPicker, statusRole, userId, widthClass = "regular",
}: ComposerPlace): { answer: CoreComposer | null; canAdd: boolean; list?: TaskList } {
  // A list does not say who is in its project, and they may add to it (ADEV-1526).
  const projects = useLoadedProjects()
  const list = lists.find(candidate => candidate.id === listId) ?? (openList && openList.id === listId ? openList : undefined)
  const onOneList = surface === "list" || surface === "boardColumn"
  // A project's destinations are the lists its List row offers; with one list there is no row.
  const destinations = onOneList ? undefined : listPicker?.choices ?? (list ? [list] : [])
  const answer = askComposer({
    surface,
    list: onOneList ? list : undefined,
    lists: destinations,
    projects,
    statusRole,
    userId,
    widthClass,
  })
  // No answer yet, nobody signed in yet, or no list to gate on (My Tasks, a view not loaded) is
  // not a refusal: the server is the authority.
  const knowsWhere = onOneList ? Boolean(list) : Boolean(destinations?.length)
  return { answer, list, canAdd: !(answer && userId && knowsWhere && !answer.canAdd) }
}
