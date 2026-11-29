"use client"

/**
 * The reader's lists as `GET /api/v1/lists` answers them: owner, members and project. The project
 * settings screen reads them for the Lists section and for who an agent policy may name
 * (ADEV-430), since it has a project id and no list.
 */
import { useCallback, useEffect, useState } from "react"
import { apiGet } from "@/lib/api"
import type { TaskList } from "@/types/task"

export function useUserLists(enabled: boolean) {
  const [lists, setLists] = useState<TaskList[] | null>(null)

  const reload = useCallback(async () => {
    try {
      const response = await apiGet("/api/v1/lists")
      const body = await response.json()
      setLists(Array.isArray(body?.lists) ? body.lists : [])
    } catch {
      setLists(current => current ?? [])
    }
  }, [])

  useEffect(() => {
    if (enabled) void reload()
  }, [enabled, reload])

  return { lists, reload }
}

/**
 * One stand-in list for a project: the first list's own fields, with the owners and members of
 * every list in the project, so a policy can name any of them. Null while loading or when the
 * project has no list yet.
 */
export function projectPolicyList(lists: TaskList[] | null, projectId: string): TaskList | null {
  const inProject = (lists ?? []).filter(list => list.projectId === projectId)
  if (inProject.length === 0) return null
  const everyone = inProject.flatMap(list => [
    ...(list.owner ? [{ userId: list.owner.id, role: "member", user: list.owner }] : []),
    ...(list.listMembers ?? []),
  ])
  return { ...inProject[0], listMembers: everyone as never }
}
