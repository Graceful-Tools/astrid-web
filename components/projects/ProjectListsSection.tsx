"use client"

/**
 * The lists in a project's group dialog (ADEV-430, ADEV-477): which lists belong to the project,
 * add and remove. It was the project picker in list settings → Board View; the rule for who may
 * move a list is the same (`listProjectMoves`, AWTD-1703) and so is the write (one PUT per list).
 */
import React from "react"
import { useSession } from "next-auth/react"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { AccessChangeConfirm } from "@/components/projects/AccessChangeConfirm"
import { useMoveIntoProject } from "@/components/projects/MoveIntoProject"
import { apiCall, refusalReason } from "@/lib/api"
import { fetchProjects, type ClientProject } from "@/lib/client-projects"
import { listProjectMoves } from "@/lib/list-project-moves"
import { useTranslations } from "@/lib/i18n/client"
import type { TaskList } from "@/types/task"

interface ProjectListsSectionProps {
  projectId: string
  lists: TaskList[] | null
  /** Re-read the lists after a move. */
  onChanged: () => void
  /** Makes a list's name open that list's settings. */
  onOpenList?: (list: TaskList) => void
}

export function ProjectListsSection({ projectId, lists, onChanged, onOpenList }: ProjectListsSectionProps) {
  const { t } = useTranslations()
  const { data: session } = useSession()
  const userId = (session?.user as { id?: string } | undefined)?.id ?? ""
  const [projects, setProjects] = React.useState<ClientProject[]>([])
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [leaving, setLeaving] = React.useState<TaskList | null>(null)
  const [adding, setAdding] = React.useState("")

  React.useEffect(() => {
    let cancelled = false
    fetchProjects()
      .then(loaded => { if (!cancelled) setProjects(loaded) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [projectId])

  const project = projects.find(candidate => candidate.id === projectId) ?? null
  const inProject = (lists ?? []).filter(list => list.projectId === projectId)
  const addable = (lists ?? []).filter(
    list => list.projectId !== projectId && listProjectMoves(userId, list, projects).destinations.includes(projectId),
  )

  const move = async (list: TaskList, target: string | null) => {
    setBusy(true)
    setError(null)
    try {
      await apiCall(`/api/v1/lists/${list.id}`, { method: "PUT", body: JSON.stringify({ projectId: target }) })
      setAdding("")
      onChanged()
    } catch (failure) {
      setError(refusalReason(failure) ?? t("projectMode.projectMoveFailed"))
    } finally {
      setBusy(false)
    }
  }

  const entering = useMoveIntoProject(({ list }) => {
    const moving = addable.find(candidate => candidate.id === list.id)
    if (!moving) return
    setAdding(moving.id)
    void move(moving, projectId)
  })

  return (
    <div className="space-y-2" data-testid="project-settings-lists">
      <h3 className="text-sm font-semibold theme-text-primary">{t("projectMode.settingsSection_lists")}</h3>
      <p className="text-xs theme-text-muted">{t("projectMode.listsHelp")}</p>
      <ul className="space-y-1">
        {inProject.map(list => (
          <li key={list.id} className="flex items-center justify-between gap-2 text-sm theme-text-primary">
            {onOpenList ? (
              <button
                type="button"
                className="truncate text-left underline-offset-2 hover:underline"
                data-testid={`project-group-open-list-${list.id}`}
                onClick={() => onOpenList(list)}
              >
                {list.name}
              </button>
            ) : (
              <span className="truncate">{list.name}</span>
            )}
            {listProjectMoves(userId, list, projects).canLeave && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                aria-label={t("projectMode.listsRemoveNamed", { list: list.name ?? "" })}
                onClick={() => setLeaving(list)}
              >
                {t("projectMode.listsRemove")}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {addable.length > 0 && (
        <Select
          value={adding}
          disabled={busy}
          onValueChange={value => {
            const list = addable.find(candidate => candidate.id === value)
            if (list) entering.ask({ list, project: { id: projectId, name: project?.name || project?.key || "" } })
          }}
        >
          <SelectTrigger className="w-56 theme-bg-tertiary theme-border theme-text-primary" aria-label={t("projectMode.listsAdd")} data-testid="project-settings-add-list">
            <SelectValue placeholder={t("projectMode.listsAdd")} />
          </SelectTrigger>
          <SelectContent className="theme-bg-primary theme-border z-above-modal">
            {addable.map(list => (
              <SelectItem key={list.id} value={list.id}>{list.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      {entering.confirm}
      {leaving && <AccessChangeConfirm
        question={{ kind: "move", list: leaving, toProjectId: null }}
        open
        detail={t("projectMode.projectLeaveConfirm", { list: leaving.name ?? "", project: project?.name || project?.key || "" })}
        confirmLabel={t("actions.confirm")}
        busy={busy}
        onCancel={() => setLeaving(null)}
        onConfirm={async () => {
          await move(leaving, null)
          setLeaving(null)
        }}
      />}
    </div>
  )
}
