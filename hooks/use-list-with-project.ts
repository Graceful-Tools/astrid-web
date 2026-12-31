"use client"

/**
 * A list with the people of its project beside it, for asking what somebody may do to it (ADEV-1582).
 * A synced list says which project it is in and not who is in that, so without this somebody here
 * only through the project reads as a passer-by, and never reaches the settings they leave from.
 *
 * Only with the `project_members` flag: until then those settings have nothing to offer them.
 */
import { useCallback } from "react"
import { useFeatureFlags } from "@/contexts/feature-flag-context"
import { useLoadedProjects } from "@/hooks/use-loaded-projects"
import { canEditListSettings, withLoadedProject, type ListLike } from "@/lib/list-permissions"
import { PROJECT_MEMBERS_FEATURE_KEY } from "@/lib/project-members-shared"

export function useListWithProject(): <T extends ListLike>(list: T) => T {
  const enabled = useFeatureFlags().isEnabled(PROJECT_MEMBERS_FEATURE_KEY)
  const projects = useLoadedProjects()
  return useCallback(
    <T extends ListLike>(list: T) => (enabled ? (withLoadedProject(list, projects) as T) : list),
    [enabled, projects],
  )
}

/** May this person change a list's settings, its project's people counted? */
export function useCanEditListSettings(userId: string | undefined): (list: ListLike) => boolean {
  const listWithProject = useListWithProject()
  return useCallback(list => canEditListSettings(listWithProject(list), userId), [listWithProject, userId])
}
