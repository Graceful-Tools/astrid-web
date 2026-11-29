"use client"

/**
 * The Statuses section of the project settings screen (ADEV-430): the board's custom columns,
 * which were the list settings "Statuses" tab. The same panel and the same statuses API; only the
 * place it is reached from moves. The columns are read from the project, as the board reads them.
 */
import React from "react"
import { ManageStatusesPanel } from "@/components/list-admin/ManageStatusesPanel"
import { fetchProjects, updateLoadedProject } from "@/lib/client-projects"
import { getProjectBoardColumns, type ProjectBoardColumn } from "@/lib/project-status"
import { useTranslations } from "@/lib/i18n/client"

export function ProjectStatusesSection({ projectId }: { projectId: string }) {
  const { t } = useTranslations()
  const [customStates, setCustomStates] = React.useState<unknown>(undefined)
  const [loaded, setLoaded] = React.useState(false)

  const load = React.useCallback(async () => {
    try {
      const project = (await fetchProjects()).find(candidate => candidate.id === projectId)
      setCustomStates(project?.customStates ?? [])
      // Let the open board show the change now, not after a reload.
      if (project) updateLoadedProject(projectId, { customStates: project.customStates })
    } catch {
      // The panel keeps what it has; a failed re-read is retried by the next change.
    } finally {
      setLoaded(true)
    }
  }, [projectId])

  React.useEffect(() => {
    void load()
  }, [load])

  // Inbox and Done are virtual: the panel manages only the status columns.
  const statuses: ProjectBoardColumn[] = React.useMemo(
    () => getProjectBoardColumns(customStates).filter(column => column.kind === "status"),
    [customStates],
  )

  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold theme-text-primary">{t("projectMode.settingsSection_statuses")}</h3>
      {loaded && <ManageStatusesPanel statuses={statuses} onChanged={() => void load()} projectId={projectId} />}
    </div>
  )
}
