"use client"

/**
 * Settings > Projects (ADEV-361, web half of ADEV-357): the person's project groups, New Project,
 * and Edit for an owner or project admin, which opens the group dialog (name, colour, lists and
 * delete; ADEV-477). Shown only with Project Mode on; the create call is the one the sidebar makes.
 * A project holding one list was made silently for that list's goals, so it is not listed.
 */
import React from "react"
import { useSession } from "next-auth/react"
import { Pencil, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ProjectGroupDialog } from "@/components/projects/ProjectGroupDialog"
import { apiPost, refusalReason } from "@/lib/api"
import { DEFAULT_LIST_COLOR } from "@/lib/brand/colors"
import {
  addLoadedProject,
  updateLoadedProject,
  type ClientProject,
} from "@/lib/client-projects"
import { mayAdministerProject } from "@/lib/list-project-moves"
import { useTranslations } from "@/lib/i18n/client"
import { useProjectMode } from "@/hooks/use-project-mode"
import { useLoadedProjects } from "@/hooks/use-loaded-projects"

interface ProjectsSettingsProps {
  onNavigate: (page: string) => void
}

export default function ProjectsSettings(_props: ProjectsSettingsProps) {
  const { t } = useTranslations()
  const { data: session } = useSession()
  const projectMode = useProjectMode()
  const projects = useLoadedProjects()
  const userId = session?.user?.id ?? ""

  const [creating, setCreating] = React.useState(false)
  const [newName, setNewName] = React.useState("")
  const [createBusy, setCreateBusy] = React.useState(false)
  const [createError, setCreateError] = React.useState<string | null>(null)
  const [editing, setEditing] = React.useState<ClientProject | null>(null)

  if (!projectMode) return null

  const projectName = (project: ClientProject) => project.name || project.key || project.id
  const groups = projects.filter(project => project.lists?.length !== 1)

  const create = async (event: React.FormEvent) => {
    event.preventDefault()
    const name = newName.trim()
    if (!name || createBusy) return
    setCreateBusy(true)
    setCreateError(null)
    try {
      const response = await apiPost("/api/v1/projects", { name })
      const { project } = await response.json()
      if (project) addLoadedProject(project)
      setCreating(false)
      setNewName("")
    } catch (error) {
      setCreateError(refusalReason(error) ?? t("projectMode.createBoardFailed"))
    } finally {
      setCreateBusy(false)
    }
  }

  return (
    <div className="space-y-4 p-2 sm:p-4" data-testid="projects-settings">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold theme-text-primary">{t("projectMode.projectsHeading")}</h1>
        <Button size="sm" data-testid="projects-settings-new" onClick={() => setCreating(open => !open)}>
          <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
          {t("projectMode.projectNew")}
        </Button>
      </div>
      {creating && (
        <form onSubmit={create} className="flex items-center gap-2" data-testid="projects-settings-create-form">
          <Input
            autoFocus
            value={newName}
            onChange={event => setNewName(event.target.value)}
            aria-label={t("projectMode.settingsNameLabel")}
            data-testid="projects-settings-new-name"
          />
          <Button type="submit" disabled={!newName.trim() || createBusy} data-testid="projects-settings-create">
            {t("projectMode.settingsSave")}
          </Button>
          <Button type="button" variant="outline" onClick={() => setCreating(false)}>
            {t("projectMode.settingsCancel")}
          </Button>
        </form>
      )}
      {createError && (
        <p role="alert" className="text-xs text-danger">{createError}</p>
      )}
      <ul className="space-y-2">
        {groups.map(project => {
          const mayEdit = mayAdministerProject(userId, project)
          return (
            <li
              key={project.id}
              data-testid={`projects-settings-row-${project.id}`}
              className="flex items-center gap-3 rounded-lg border theme-border theme-bg-secondary p-3"
            >
              <span
                aria-hidden="true"
                className="h-3 w-3 shrink-0 rounded-full"
                style={{ backgroundColor: project.color ?? DEFAULT_LIST_COLOR }}
              />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium theme-text-primary">{projectName(project)}</div>
                {project.description && (
                  <div className="truncate text-sm theme-text-muted">{project.description}</div>
                )}
              </div>
              {mayEdit && (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={t("projectMode.boardSettings")}
                  title={t("projectMode.boardSettings")}
                  data-testid={`projects-settings-edit-${project.id}`}
                  onClick={() => setEditing(project)}
                >
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      {editing && (
        <ProjectGroupDialog
          projectId={editing.id}
          projectName={projectName(editing)}
          projectColor={editing.color ?? DEFAULT_LIST_COLOR}
          project={editing}
          open
          onSaved={changes => updateLoadedProject(editing.id, changes)}
          onOpenChange={open => {
            if (!open) setEditing(null)
          }}
        />
      )}
    </div>
  )
}
