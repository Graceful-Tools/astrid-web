"use client"

/**
 * The open project board (AWTD-1660), mounted by the task view in place of the
 * list whenever a project is selected.
 *
 * Loaded lazily with the board (components/TaskManager/lazy-panels.tsx): the
 * task view itself only knows the selected project id (hooks/use-selected-project),
 * so the gating below costs the first load nothing. When the person does not
 * have Project Mode, or the project is not one of theirs, it closes the
 * selection once the projects have loaded and the list view comes back.
 */
import React from "react"
import { ProjectBoard, type ProjectBoardProps } from "@/components/projects/ProjectBoard"
import { setSelectedProjectId, useSelectedProjectId } from "@/hooks/use-selected-project"
import { useFeatureFlags } from "@/contexts/feature-flag-context"
import { useProjectMode } from "@/hooks/use-project-mode"
import { useLoadedProjects } from "@/hooks/use-loaded-projects"
import { listProjectMoves, mayAdministerProject } from "@/lib/list-project-moves"
import { peekLoadedProjects } from "@/lib/client-projects"
import type { Task, TaskList, User } from "@/types/task"

interface ProjectBoardHostProps {
  lists: TaskList[]
  tasks: Task[]
  currentUser?: User | null
  onUpdateTask: (task: Task) => void
  onCopyTask?: ProjectBoardProps["onCopyTask"]
  onDeleteTask?: ProjectBoardProps["onDeleteTask"]
  onCreateTask: ProjectBoardProps["onCreateTask"]
  onOpenTask?: ProjectBoardProps["onOpenTask"]
  selectedTaskId?: string | null
  isOneColumn?: boolean
  /** The top header is showing and carries the project's funnel and gear (ADEV-905). */
  headerHasControls?: boolean
  /** The view's Sort & Filters state; the board applies its `filters` to every row (ADEV-156). */
  filterState?: { filters: Omit<NonNullable<ProjectBoardProps["liveFilters"]>, "dueDate"> & { dueDate: string } }
  /** What the board's gear needs to open a list's settings (ADEV-477). */
  listSettings?: ProjectBoardProps["listSettings"]
}

export function ProjectBoardHost({ lists, tasks, currentUser, onUpdateTask, onCopyTask, onDeleteTask, onCreateTask, onOpenTask, selectedTaskId, isOneColumn, headerHasControls, filterState, listSettings }: ProjectBoardHostProps) {
  const projectId = useSelectedProjectId()
  const enabled = useProjectMode()
  // Until the flags are read, project_mode is off because it is unknown; closing the selection then lost the board (ADEV-1084).
  const { loaded: flagsLoaded = true } = useFeatureFlags()
  const projects = useLoadedProjects()
  const project = projectId && enabled ? projects.find(candidate => candidate.id === projectId) : undefined

  React.useEffect(() => {
    if (!projectId || project || !flagsLoaded) return
    // Ask the shared cache, not `projects`: that hook state trails the cache by a render, and a project
    // the cache already holds was closed in that gap, so the board never drew (ADEV-1084).
    const loaded = peekLoadedProjects()
    if (loaded !== null && (!enabled || !loaded.some(candidate => candidate.id === projectId))) setSelectedProjectId(null)
  }, [projectId, project, projects, flagsLoaded, enabled])

  if (!project) return null
  return (
    <ProjectBoard
      key={project.id}
      projectId={project.id}
      projectName={project.name || project.key || ""}
      canEditSettings={mayAdministerProject(currentUser?.id ?? "", project)}
      lists={lists}
      allTasks={tasks}
      currentUser={currentUser}
      onUpdateTask={onUpdateTask}
      onCopyTask={onCopyTask}
      onDeleteTask={onDeleteTask}
      onCreateTask={onCreateTask}
      onOpenTask={onOpenTask}
      selectedTaskId={selectedTaskId}
      isOneColumn={isOneColumn}
      headerHasControls={headerHasControls}
      listSettings={listSettings}
      // The saved due-date window is validated where the filter state is built (savedDueDateFilter).
      liveFilters={filterState?.filters as ProjectBoardProps["liveFilters"]}
    />
  )
}
