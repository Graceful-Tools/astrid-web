"use client"

/**
 * The group dialog (ADEV-477): a project is just a group of lists, so this is all there is to
 * edit about one: its name and colour (saved as you go), which lists are in it, and delete.
 * Goals, agents and statuses live in a list's settings (ADEV-474); each list's name here opens
 * that list's settings.
 */
import React from "react"
import { useSession } from "next-auth/react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { apiCall, apiPatch, refusalReason } from "@/lib/api"
import { cn } from "@/lib/utils"
import { removeLoadedProject, renameLoadedProject } from "@/lib/client-projects"
import { mayDeleteProject } from "@/lib/list-project-moves"
import { useTranslations } from "@/lib/i18n/client"
import { ProjectListsSection } from "@/components/projects/ProjectListsSection"
import { useLoadedProjects } from "@/hooks/use-loaded-projects"
import { useUserLists } from "@/hooks/use-user-lists"
import { DEFAULT_LIST_COLOR, LIST_COLOR_PALETTE } from "@/lib/brand/colors"

type AutosaveField = "name" | "color"
type FieldSaveState = "saving" | "saved" | "failed"

interface ProjectGroupDialogProps {
  projectId: string
  projectName: string
  projectColor?: string | null
  /** The project as saved, so a list can follow an edit without a reload. */
  onSaved?: (changes: { name: string; color: string }) => void
  /** Opens a member list's settings (the dialog closes first). */
  onOpenList?: (listId: string) => void
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function ProjectGroupDialog({
  projectId,
  projectName,
  projectColor,
  onSaved,
  onOpenList,
  open,
  onOpenChange,
}: ProjectGroupDialogProps) {
  const { t } = useTranslations()
  const { data: session } = useSession()
  const userId = (session?.user as { id?: string } | undefined)?.id ?? ""
  const project = useLoadedProjects().find(candidate => candidate.id === projectId)
  const { lists, reload: reloadLists } = useUserLists(open)
  const storedColor = projectColor ?? DEFAULT_LIST_COLOR
  const [name, setName] = React.useState(projectName)
  const [color, setColor] = React.useState(storedColor)
  const [fieldState, setFieldState] = React.useState<Partial<Record<AutosaveField, FieldSaveState>>>({})
  const [confirmingDelete, setConfirmingDelete] = React.useState(false)
  const [deleteBusy, setDeleteBusy] = React.useState(false)
  const [deleteError, setDeleteError] = React.useState<string | null>(null)

  // `typed` and `stored` are refs so a timer or a close always sees the latest text.
  const typed = React.useRef({ name, color })
  typed.current = { name, color }
  const stored = React.useRef({ name: projectName, color: storedColor })
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  React.useEffect(() => {
    if (open) {
      setName(projectName)
      setColor(storedColor)
      setFieldState({})
      stored.current = { name: projectName, color: storedColor }
    }
  }, [open, projectName, storedColor])

  React.useEffect(() => () => clearTimeout(timer.current), [])

  const saveField = async (field: AutosaveField): Promise<boolean> => {
    if (field === "name") clearTimeout(timer.current)
    const value = field === "name" ? typed.current.name.trim() : typed.current.color
    const before = stored.current[field]
    if (field === "color" ? value.toLowerCase() === before.toLowerCase() : value === before) return true
    if (field === "name" && !value) return true
    setFieldState(current => ({ ...current, [field]: "saving" }))
    try {
      await apiPatch(`/api/v1/projects/${projectId}`, { [field]: value })
      stored.current = { ...stored.current, [field]: value }
      if (field === "name") renameLoadedProject(projectId, value)
      onSaved?.(stored.current)
      setFieldState(current => ({ ...current, [field]: "saved" }))
      return true
    } catch {
      setFieldState(current => ({ ...current, [field]: "failed" }))
      return false
    }
  }

  // Done, Escape and a click outside all land here: save what is pending first, and stay open on a
  // failure so what was typed is not lost.
  const finish = async () => {
    const results = await Promise.all((["name", "color"] as const).map(saveField))
    if (results.every(Boolean)) onOpenChange(false)
  }

  const fieldStatus = (field: AutosaveField) => {
    const state = fieldState[field]
    if (!state) return null
    return (
      <span
        role={state === "failed" ? "alert" : "status"}
        data-testid={`project-settings-status-${field}`}
        className={cn("text-xs font-normal", state === "failed" ? "text-danger" : "theme-text-muted")}
      >
        {t(`projectMode.settingsField_${state}`)}
      </span>
    )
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

  return (
    <Dialog open={open} onOpenChange={next => (next ? onOpenChange(next) : void finish())}>
      <DialogContent data-testid="project-settings-dialog">
        <form onSubmit={event => (event.preventDefault(), void finish())} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{t("projectMode.groupTitle")}</DialogTitle>
          </DialogHeader>
          <label className="block space-y-1 text-sm theme-text-primary">
            <span className="flex items-center justify-between">
              {t("projectMode.settingsNameLabel")}
              {fieldStatus("name")}
            </span>
            <Input
              value={name}
              onChange={event => {
                setName(event.target.value)
                clearTimeout(timer.current)
                timer.current = setTimeout(() => void saveField("name"), 800)
              }}
              onBlur={() => void saveField("name")}
              data-testid="project-settings-name"
            />
          </label>
          <div className="flex items-center justify-between text-sm theme-text-primary">
            <span className="flex items-center gap-2">
              {t("listSettings.color.label")} {fieldStatus("color")}
            </span>
            <div className="flex flex-wrap justify-end gap-1.5" role="radiogroup" aria-label={t("listSettings.color.label")}>
              {LIST_COLOR_PALETTE.map(swatch => (
                <button
                  key={swatch}
                  type="button"
                  role="radio"
                  aria-checked={color.toLowerCase() === swatch}
                  aria-label={swatch}
                  data-testid={`project-settings-color-${swatch}`}
                  onClick={() => {
                    setColor(swatch)
                    typed.current = { ...typed.current, color: swatch }
                    void saveField("color")
                  }}
                  className={`h-6 w-6 rounded-full ring-offset-1 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand ${color.toLowerCase() === swatch ? "ring-2 ring-brand" : ""}`}
                  style={{ backgroundColor: swatch }}
                />
              ))}
            </div>
          </div>
          <div className="max-h-72 overflow-y-auto border-t theme-border pt-3">
            <ProjectListsSection
              projectId={projectId}
              lists={lists}
              onChanged={() => void reloadLists()}
              onOpenList={
                onOpenList
                  ? listId => {
                      onOpenChange(false)
                      onOpenList(listId)
                    }
                  : undefined
              }
            />
          </div>
          <DialogFooter className="items-center sm:justify-between">
            {project && mayDeleteProject(userId, project) ? (
              <Button
                type="button"
                variant="outline"
                className="text-danger"
                data-testid="project-settings-delete"
                onClick={() => setConfirmingDelete(true)}
              >
                {t("projectMode.deleteProject")}
              </Button>
            ) : (
              <span />
            )}
            <Button type="submit" data-testid="project-settings-done">
              {t("actions.done")}
            </Button>
          </DialogFooter>
        </form>
        <ConfirmDialog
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
