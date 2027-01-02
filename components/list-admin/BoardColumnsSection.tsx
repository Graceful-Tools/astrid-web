"use client"

/**
 * The columns of a project's board, under their heading: in the board row of a list in the project
 * (ADEV-530), and in the project's own settings (ADEV-1684). Both edit the same ones.
 */
import { ManageStatusesPanel } from "@/components/list-admin/ManageStatusesPanel"
import { useTranslations } from "@/lib/i18n/client"
import type { ProjectBoardColumn } from "@/lib/project-status"

interface BoardColumnsSectionProps {
  projectId: string
  statuses: ProjectBoardColumn[]
  /** Reload lists after a status column is renamed/reordered/added. */
  onStatusesChanged?: () => void
}

export function BoardColumnsSection({ projectId, statuses, onStatusesChanged }: BoardColumnsSectionProps) {
  const { t } = useTranslations()
  return (
    <div className="border-t theme-border pt-3" data-testid="list-board-statuses">
      <h3 className="mb-2 text-sm font-semibold theme-text-primary">{t("projectMode.settingsSection_statuses")}</h3>
      {/* Inbox and Done are drawn by the board itself, so they are not columns to edit. */}
      <ManageStatusesPanel statuses={statuses.filter(({ kind }) => kind === "status")}onChanged={() => onStatusesChanged?.()} projectId={projectId} />
    </div>
  )
}
