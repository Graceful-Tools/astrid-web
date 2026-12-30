import { useMemo } from "react"
import { useLoadedProjects } from "@/hooks/use-loaded-projects"
import { taskEditAccess } from "@/lib/list-permissions"
import type { Task, TaskList, User } from "@/types/task"

/**
 * May this person edit a task? The one answer for task details and for anything that acts on several
 * selected tasks (ADEV-1503). It joins the projects the browser has loaded, which a list does not carry.
 */
export function useTaskEditAccess(user: User | null | undefined, lists: readonly TaskList[]): (task: Task) => boolean {
  const projects = useLoadedProjects()
  return useMemo(() => (user ? taskEditAccess(user, lists, projects) : () => false), [user, lists, projects])
}
