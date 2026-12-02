"use client"

/**
 * Board rows in list settings (ADEV-530): which lists this person's board for the project draws
 * as rows. The same choice the board's own "Add list" and × save, through the same hook.
 */
import React from "react"
import { Plus, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useTranslations } from "@/lib/i18n/client"
import { useProjectBoardRows } from "@/hooks/use-project-board-rows"
import { useUserLists } from "@/hooks/use-user-lists"
import { addBoardRow, boardRowCandidates, removeBoardRow, resolveBoardRows } from "@/lib/project-board-rows"

interface BoardRowsSectionProps {
  projectId: string
}

export function BoardRowsSection({ projectId }: BoardRowsSectionProps) {
  const { t } = useTranslations()
  const { lists } = useUserLists(true)
  const { listIds, loaded, saveFailed, save } = useProjectBoardRows(projectId)

  const all = lists ?? []
  const rows = resolveBoardRows(listIds, projectId, all)
  const rowIds = rows.map(row => row.id)
  const candidates = boardRowCandidates(all, rowIds)

  if (!loaded || lists === null) return null

  return (
    <section className="space-y-2" data-testid="list-board-rows">
      <h3 className="text-sm font-semibold theme-text-primary">{t("projectMode.settingsSection_rows")}</h3>
      <p className="text-xs theme-text-muted">{t("projectMode.boardRowsHint")}</p>
      <ul className="space-y-1">
        {rows.map(row => (
          <li key={row.id} className="flex items-center gap-1" data-testid={`board-row-${row.id}`}>
            <span className="flex-1 truncate text-sm theme-text-primary">{row.name}</span>
            <button
              type="button"
              onClick={() => void save(removeBoardRow(rowIds, row.id))}
              className="theme-text-muted hover:text-danger p-1 shrink-0"
              aria-label={t("projectMode.boardRemoveRow", { name: row.name })}
              data-testid={`board-row-remove-${row.id}`}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </li>
        ))}
      </ul>
      {candidates.length > 0 && (
        <div className="space-y-1 border-t theme-border pt-2" aria-label={t("projectMode.boardRowsAdd")}>
          {candidates.map(candidate => (
            <Button
              key={candidate.id}
              size="sm"
              variant="outline"
              className="mr-1"
              data-testid={`board-row-add-${candidate.id}`}
              onClick={() => void save(addBoardRow(rowIds, candidate.id))}
            >
              <Plus className="w-4 h-4 mr-1" /> {candidate.name}
            </Button>
          ))}
        </div>
      )}
      {saveFailed && <p role="alert" className="text-xs text-danger">{t("projectMode.boardSaveFailed")}</p>}
    </section>
  )
}
