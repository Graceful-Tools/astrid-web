"use client"

/**
 * The group dialog (ADEV-477): a project is just a group of lists, so this is all that is left of
 * project settings — the name, the colour, which lists are in it, and delete. Goals, agents and
 * statuses are edited in a list's settings (ADEV-474). Opened by the board's gear when the board
 * shows several lists, and by Settings → Projects. Save writes the name and colour; moving a list
 * in or out writes at once, as it does in the lists section.
 */
import React from "react"
import { useSession } from "next-auth/react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { AccessChangeConfirm } from "@/components/projects/AccessChangeConfirm"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { ProjectListsSection } from "@/components/projects/ProjectListsSection"
import { apiCall, apiPatch, refusalReason } from "@/lib/api"
import { DEFAULT_LIST_COLOR, LIST_COLOR_PALETTE } from "@/lib/brand/colors"
import { removeLoadedProject, renameLoadedProject } from "@/lib/client-projects"
import { mayDeleteProject } from "@/lib/list-project-moves"
import { useTranslations } from "@/lib/i18n/client"
import { useUserLists } from "@/hooks/use-user-lists"
import type { TaskList } from "@/types/task"

interface ProjectGroupDialogProps {
  projectId: string
  projectName: string
  projectColor?: string | null
  /** The project as saved, so a list can follow an edit without a reload. */
  onSaved?: (changes: { name: string; color: string }) => void
  /** Makes each list's name open that list's settings. */
  onOpenList?: (list: TaskList) => void
  /** The owner may delete the group; the lists stay. Needs the project's owner. */
  project?: { id: string; ownerId?: string | null; members?: Array<{ userId: string; role?: string | null }> | null }
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function ProjectGroupDialog({
  projectId,
  projectName,
  projectColor,
  onSaved,
  onOpenList,
  project,
  open,
  onOpenChange,
}: ProjectGroupDialogProps) {
  const { t } = useTranslations()
  const { data: session } = useSession()
  const userId = (session?.user as { id?: string } | undefined)?.id ?? ""
  const { lists, reload: reloadLists } = useUserLists(open)
  const storedColor = projectColor ?? DEFAULT_LIST_COLOR
  const [name, setName] = React.useState(projectName)
  const [color, setColor] = React.useState(storedColor)
  const [saving, setSaving] = React.useState(false)
  const [failed, setFailed] = React.useState(false)
  const [confirmingDelete, setConfirmingDelete] = React.useState(false)
  const [deleteBusy, setDeleteBusy] = React.useState(false)
  const [deleteError, setDeleteError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (open) {
      setName(projectName)
      setColor(storedColor)
      setFailed(false)
    }
  }, [open, projectName, storedColor])

  const trimmed = name.trim()
  const colorChanged = color.toLowerCase() !== storedColor.toLowerCase()

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!trimmed || saving) return
    if (trimmed === projectName && !colorChanged) {
      onOpenChange(false)
      return
    }
    setSaving(true)
    setFailed(false)
    try {
      await apiPatch(`/api/v1/projects/${projectId}`, {
        ...(trimmed !== projectName ? { name: trimmed } : {}),
        ...(colorChanged ? { color } : {}),
      })
      if (trimmed !== projectName) renameLoadedProject(projectId, trimmed)
      onSaved?.({ name: trimmed, color })
      onOpenChange(false)
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }

  const confirmDelete = async () => {
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await apiCall(`/api/v1/projects/${projectId}`, { method: "DELETE" })
      removeLoadedProject(projectId)
      setConfirmingDelete(false)
      onOpenChange(false)
    } catch (error) {
      setDeleteError(refusalReason(error) ?? t("projectMode.deleteProjectFailed"))
    } finally {
      setDeleteBusy(false)
    }
  }

  const mayDelete = project ? mayDeleteProject(userId, project) : false

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto supports-[height:100dvh]:max-h-[90dvh]" data-testid="project-settings-dialog">
        <form onSubmit={event => void save(event)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{t("projectMode.settingsTitle")}</DialogTitle>
          </DialogHeader>
          <label className="block space-y-1 text-sm theme-text-primary">
            {t("projectMode.settingsNameLabel")}
            <Input autoFocus value={name} onChange={event => setName(event.target.value)} data-testid="project-settings-name" />
          </label>
          <div className="flex items-center justify-between text-sm theme-text-primary">
            {t("listSettings.color.label")}
            <div className="flex flex-wrap justify-end gap-1.5" role="radiogroup" aria-label={t("listSettings.color.label")}>
              {LIST_COLOR_PALETTE.map(swatch => (
                <button
                  key={swatch}
                  type="button"
                  role="radio"
                  aria-checked={color.toLowerCase() === swatch}
                  aria-label={swatch}
                  data-testid={`project-settings-color-${swatch}`}
                  onClick={() => setColor(swatch)}
                  className={`h-6 w-6 rounded-full ring-offset-1 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand ${color.toLowerCase() === swatch ? "ring-2 ring-brand" : ""}`}
                  style={{ backgroundColor: swatch }}
                />
              ))}
            </div>
          </div>
          <div className="max-h-72 overflow-y-auto border-t theme-border pt-3">
            <ProjectListsSection projectId={projectId} lists={lists} onChanged={() => void reloadLists()} onOpenList={onOpenList} />
          </div>
          {failed && <p role="alert" className="text-xs text-danger">{t("projectMode.settingsSaveFailed")}</p>}
          <DialogFooter className="sm:justify-between">
            {mayDelete ? (
              <Button
                type="button"
                variant="outline"
                className="text-danger"
                data-testid="project-settings-delete"
                onClick={() => setConfirmingDelete(true)}
              >
                {t("projectMode.deleteProject")}
              </Button>
            ) : <span />}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {t("projectMode.settingsCancel")}
              </Button>
              <Button type="submit" disabled={!trimmed || saving} data-testid="project-settings-save">
                {t("projectMode.settingsSave")}
              </Button>
            </div>
          </DialogFooter>
        </form>
        <AccessChangeConfirm
          question={{ kind: "delete", projectId }}
          open={confirmingDelete}
          title={t("projectMode.deleteProjectConfirm", { name: projectName })}
          detail={t("projectMode.deleteProjectDetail")}
          confirmLabel={t("projectMode.deleteProjectAction")}
          busy={deleteBusy}
          error={deleteError}
          confirmTestId="projects-settings-delete-confirm"
          onCancel={() => {
            setConfirmingDelete(false)
            setDeleteError(null)
          }}
          onConfirm={() => void confirmDelete()}
        />
      </DialogContent>
    </Dialog>
  )
}
