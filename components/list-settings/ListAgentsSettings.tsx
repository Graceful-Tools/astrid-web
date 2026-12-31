"use client"

/**
 * The Project & Agents tab of list settings (ADEV-474, ADEV-530): one scrolling page. The project
 * (which project, board on or off, key), the board's columns and rows, then goals and guardrails,
 * saved as you go against the list's project (ADEV-446), "How ideas are judged", the AI agent and
 * the agent policy. The list description is Admin's now.
 */
import React from "react"
import dynamic from "next/dynamic"
import { loadWhenOnline } from "@/lib/load-when-online"
import { useTranslations } from "@/lib/i18n/client"
import { AUTOSAVE_DEBOUNCE_MS } from "@/lib/touch-timing"
import { cn } from "@/lib/utils"
import { JudgingSourcesRow } from "@/components/projects/JudgingSourcesRow"
import { ProjectGoalsEditor, withoutDraftIds } from "@/components/projects/ProjectGoalsEditor"
import { BoardViewSection } from "@/components/list-admin/BoardViewSection"
import { CAPABILITIES } from "@/lib/brand/capabilities"
import type { ProjectBoardColumn } from "@/lib/project-status"
import { ListAiAgentSection } from "@/components/list-admin/ListAiAgentSection"
import { useListGoals, useProjectGoals } from "@/hooks/use-project-goals"
import { useUserLists } from "@/hooks/use-user-lists"
import { EMPTY_GOALS_AND_GUARDRAILS, type GoalsAndGuardrails } from "@/lib/goals-guardrails"
import type { TaskList } from "@/types/task"

// The orchestration policy (AWTD-1693) loads only when list settings open, so it costs no route
// its first load (npm run check:bundle).
const OrchestrationPolicySection = dynamic(() => loadWhenOnline(() => import("@/components/list-admin/OrchestrationPolicySection")), { ssr: false })

// Board rows load only when the tab is open, like the policy above (npm run check:bundle, ADEV-530).
const BoardRowsSection = dynamic(
  () => loadWhenOnline(() => import("@/components/list-admin/BoardRowsSection")).then(module => module.BoardRowsSection),
  { ssr: false },
)


type SaveState = "saving" | "saved" | "failed"

interface ListAgentsSettingsProps {
  list: TaskList
  canEditSettings: boolean
  onUpdate: (list: TaskList) => void
  currentUserId?: string
  onProjectBoardCreated?: (projectLists: TaskList[]) => void
  onProjectBoardRemoved?: (projectId: string, detachedListIds: string[]) => void
  /** The board's status columns, drawn under the project row when the list has a board. */
  statuses?: ProjectBoardColumn[]
  onStatusesChanged?: () => void
}

export function ListAgentsSettings({
  list,
  canEditSettings,
  onUpdate,
  currentUserId,
  onProjectBoardCreated,
  onProjectBoardRemoved,
  statuses,
  onStatusesChanged,
}: ListAgentsSettingsProps) {
  const { t } = useTranslations()
  const projectId = list.projectId ?? null
  const canHoldGoals = !list.isVirtual && list.listType !== "status"
  // A list in no project edits goals only when it can save them: the first save gives it a project
  // behind the scenes (ADEV-476), so the person sees the same editor, empty.
  const inProject = Boolean(projectId) && canHoldGoals
  const hasGoals = canHoldGoals && (inProject || canEditSettings)
  const project = useProjectGoals(inProject ? projectId : null)
  const alone = useListGoals(hasGoals && !inProject ? list.id : null)
  const storedGoals = inProject ? project.state : alone.state
  const save = inProject ? project.save : alone.save
  const goalsProjectId = inProject ? projectId : alone.state?.projectId ?? null
  const { lists } = useUserLists(inProject)
  const [goals, setGoals] = React.useState<GoalsAndGuardrails>(EMPTY_GOALS_AND_GUARDRAILS)
  const [touched, setTouched] = React.useState(false)
  const [saveState, setSaveState] = React.useState<SaveState | null>(null)
  const typed = React.useRef(goals)
  const dirty = React.useRef(false)
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const saveRef = React.useRef(save)
  saveRef.current = save

  // Load what is stored into the editor, until the person starts editing it.
  React.useEffect(() => {
    if (storedGoals && !touched) setGoals({ goals: storedGoals.goals, guardrails: storedGoals.guardrails })
  }, [storedGoals, touched])

  const flush = React.useCallback(async () => {
    clearTimeout(timer.current)
    if (!dirty.current) return
    setSaveState("saving")
    try {
      // Blank rows are dropped by the server (lib/goals-guardrails.ts), so half-typed rows are harmless.
      await saveRef.current(withoutDraftIds(typed.current) as GoalsAndGuardrails)
      dirty.current = false
      setSaveState("saved")
    } catch {
      setSaveState("failed")
    }
  }, [])

  // A tab switch or a close saves what is pending rather than dropping it.
  React.useEffect(() => () => void flush(), [flush])

  const sharedWith = projectId ? (lists ?? []).filter(other => other.projectId === projectId && other.id !== list.id).length : 0

  return (
    <div className="space-y-4" data-testid="list-agents-settings">
      {/* Project (which project, board on or off, key), then the board's columns (ADEV-530). */}
      <BoardViewSection
        list={list}
        currentUserId={currentUserId}
        canEditSettings={canEditSettings}
        onUpdate={onUpdate}
        onProjectBoardCreated={onProjectBoardCreated}
        onProjectBoardRemoved={onProjectBoardRemoved}
        statuses={statuses}
        onStatusesChanged={onStatusesChanged}
      />

      {/* Board rows: a person's own choice, so any member of the project may set it. */}
      {projectId && CAPABILITIES.projectMode && <BoardRowsSection projectId={projectId} />}

      {hasGoals && (
        <section className="space-y-2" data-testid="list-agents-goals">
          <h3 className="flex items-center justify-between text-sm font-semibold theme-text-primary">
            {t("projectMode.goals.title")}
            {saveState && (
              <span
                role={saveState === "failed" ? "alert" : "status"}
                data-testid="list-agents-goals-status"
                className={cn("text-xs font-normal", saveState === "failed" ? "text-danger" : "theme-text-muted")}
              >
                {t(`projectMode.settingsField_${saveState}`)}
              </span>
            )}
          </h3>
          {sharedWith > 0 && (
            <p className="text-xs theme-text-muted" data-testid="list-agents-goals-shared">
              {t("listSettings.agentsSharedGoals", { count: String(sharedWith) })}
            </p>
          )}
          <ProjectGoalsEditor
            projectId={goalsProjectId}
            value={goals}
            workByGoal={storedGoals?.workByGoal ?? {}}
            onChange={next => {
              setGoals(next)
              setTouched(true)
              typed.current = next
              dirty.current = true
              clearTimeout(timer.current)
              timer.current = setTimeout(() => void flush(), AUTOSAVE_DEBOUNCE_MS)
            }}
          />
          <div className="space-y-2 border-t theme-border pt-3" data-testid="list-agents-judged">
            <h4 className="text-sm font-medium theme-text-primary">{t("projectMode.judgedTitle")}</h4>
            {canEditSettings && <OrchestrationPolicySection list={list} parts={["tradeoff"]} />}
            <JudgingSourcesRow projectId={goalsProjectId} />
          </div>
        </section>
      )}

      {/* Everything AI about this list: model, repo, per-list loop */}
      <ListAiAgentSection list={list} canEditSettings={canEditSettings} onUpdate={onUpdate} />

      {/* Orchestration policy: who takes Ready work, what agents may do alone, who they ask */}
      {/* Where there are no goals to sit under, it keeps its trade-off part too. */}
      {canEditSettings && <OrchestrationPolicySection list={list} parts={hasGoals ? ["agents"] : ["agents", "tradeoff"]} />}

    </div>
  )
}
