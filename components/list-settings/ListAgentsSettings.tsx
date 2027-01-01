"use client"

/**
 * The Project & Agents tab of list settings (ADEV-474, ADEV-530) and of project settings (ADEV-1684):
 * one scrolling page. The project (which one and board on or off, for a list; its key), the board's
 * columns and rows, then goals and guardrails, saved as you go against the project (ADEV-446), "How
 * ideas are judged", the AI agent and the agent policy. Which of these are drawn, and in what order,
 * is astrid-core's (`settingsLayout`). Goals belong to the project, so both places edit the same ones.
 */
import React from "react"
import dynamic from "next/dynamic"
import { loadWhenOnline } from "@/lib/load-when-online"
import { useTranslations } from "@/lib/i18n/client"
import { AUTOSAVE_DEBOUNCE_MS } from "@/lib/touch-timing"
import { cn } from "@/lib/utils"
import { JudgingSourcesRow } from "@/components/projects/JudgingSourcesRow"
import { ProjectGoalsEditor, withoutDraftIds } from "@/components/projects/ProjectGoalsEditor"
import { BoardColumnsSection } from "@/components/list-admin/BoardColumnsSection"
import { BoardViewSection } from "@/components/list-admin/BoardViewSection"
import { ListAgentRoster } from "@/components/list-admin/ListAgentRoster"
import { ListAiAgentSection } from "@/components/list-admin/ListAiAgentSection"
import { ProjectKeyField } from "@/components/list-admin/ProjectKeyField"
import { CAPABILITIES } from "@/lib/brand/capabilities"
import type { ProjectBoardColumn } from "@/lib/project-status"
import { useListGoals, useProjectGoals } from "@/hooks/use-project-goals"
import { useUserLists } from "@/hooks/use-user-lists"
import { EMPTY_GOALS_AND_GUARDRAILS, type GoalsAndGuardrails } from "@/lib/goals-guardrails"
import { settingsLayout, settingsParts } from "@/lib/list-settings-layout"
import type { SettingsSubject } from "@/lib/settings-subject"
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

interface ForList {
  list: TaskList
  project?: undefined
  lists?: undefined
  onUpdate: (list: TaskList) => void
  currentUserId?: string
  onProjectBoardCreated?: (projectLists: TaskList[]) => void
  onProjectBoardRemoved?: (projectId: string, detachedListIds: string[]) => void
}

interface ForProject {
  project: { id: string; key?: string | null }
  /** The project's own lists, which hold the AI agent's settings; null while they load. */
  lists: TaskList[] | null
  list?: undefined
  onUpdate?: undefined
  currentUserId?: undefined
  onProjectBoardCreated?: undefined
  onProjectBoardRemoved?: undefined
}

type ListAgentsSettingsProps = (ForList | ForProject) & {
  canEditSettings: boolean
  /** The board's status columns, drawn under the project row when there is a board. */
  statuses?: ProjectBoardColumn[]
  onStatusesChanged?: () => void
}

export function ListAgentsSettings({
  list,
  project: ofProject,
  lists: projectLists,
  canEditSettings,
  onUpdate,
  currentUserId,
  onProjectBoardCreated,
  onProjectBoardRemoved,
  statuses,
  onStatusesChanged,
}: ListAgentsSettingsProps) {
  const { t } = useTranslations()
  const subject: SettingsSubject = ofProject ? { for: "project", id: ofProject.id } : { for: "list", id: list.id }
  const projectId = ofProject ? ofProject.id : list.projectId ?? null
  const canHoldGoals = ofProject !== undefined || (!list.isVirtual && list.listType !== "status")
  // A list in no project edits goals only when it can save them: the first save gives it a project
  // behind the scenes (ADEV-476), so the person sees the same editor, empty.
  const inProject = Boolean(projectId) && canHoldGoals
  const hasGoals = canHoldGoals && (inProject || canEditSettings)
  const project = useProjectGoals(inProject ? projectId : null)
  const alone = useListGoals(hasGoals && !inProject ? subject.id : null)
  const storedGoals = inProject ? project.state : alone.state
  const save = inProject ? project.save : alone.save
  const goalsProjectId = inProject ? projectId : alone.state?.projectId ?? null
  const { lists } = useUserLists(inProject && !ofProject)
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

  const settingsFor = subject.for
  const sections = settingsLayout({
    settingsFor,
    isSavedFilter: Boolean(list?.isVirtual),
    canEditSettings,
    // Saved goals give a list a quiet project (ADEV-476), and with it services and judging.
    inProject: Boolean(projectId ?? goalsProjectId),
    // On web a project always has its board, where the deployment has boards at all.
    hasBoard: Boolean(projectId) && CAPABILITIES.projectMode,
  }).find(tab => tab.id === "projectAgents")?.sections ?? []
  const showsRoster = settingsParts({ settingsFor, isSavedFilter: Boolean(list?.isVirtual), canEditSettings, canEditTasks: true })
    .some(part => part.id === "agentsAlive")

  const sharedWith = !ofProject && projectId
    ? (lists ?? []).filter(other => other.projectId === projectId && other.id !== subject.id).length
    : 0
  const roster = showsRoster && <ListAgentRoster subject={subject} />
  const policyOf = ofProject ? { project: ofProject } : { list }
  // A list in no project has no "How ideas are judged", so the policy keeps its trade-off part too.
  const ideasApart = hasGoals && sections.includes("ideas")

  const drawn: Record<string, () => React.ReactNode> = {
    project: () => ofProject ? (
      CAPABILITIES.projectMode && <ProjectKeyField projectId={ofProject.id} projectKey={ofProject.key} />
    ) : (
      // Which project, board on or off and key, with the board's columns in the same box (ADEV-530).
      <BoardViewSection
        list={list}
        currentUserId={currentUserId}
        canEditSettings={canEditSettings}
        onUpdate={onUpdate!}
        onProjectBoardCreated={onProjectBoardCreated}
        onProjectBoardRemoved={onProjectBoardRemoved}
        statuses={statuses}
        onStatusesChanged={onStatusesChanged}
      />
    ),
    boardColumns: () => ofProject && (
      <BoardColumnsSection projectId={ofProject.id} statuses={statuses ?? []} onStatusesChanged={onStatusesChanged} />
    ),
    // A person's own choice, so any member of the project may set it.
    boardRows: () => projectId && <BoardRowsSection projectId={projectId} />,
    goals: () => hasGoals && (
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
      </section>
    ),
    // The services that judge an idea are its connected services, so they are drawn under it (ADEV-475).
    ideas: () => hasGoals && (
      <section className="space-y-2 border-t theme-border pt-3" data-testid="list-agents-judged">
        <h4 className="text-sm font-medium theme-text-primary">{t("projectMode.judgedTitle")}</h4>
        {canEditSettings && <OrchestrationPolicySection {...policyOf} parts={["tradeoff"]} />}
        {sections.includes("connectedServices") && <JudgingSourcesRow projectId={goalsProjectId} />}
      </section>
    ),
    // Everything AI: who may give agents work, which are alive, model, repo, and a list's own loop.
    aiAgent: () => {
      if (!ofProject) return <ListAiAgentSection list={list} canEditSettings={canEditSettings} onUpdate={onUpdate!} roster={roster} />
      // With no list yet there is nowhere to save a choice.
      return projectLists && projectLists.length > 0 && (
        <ListAiAgentSection lists={projectLists} canEditSettings={canEditSettings} roster={roster} />
      )
    },
    // Who takes Ready work, what agents may do alone, who they ask.
    agentPolicy: () => canEditSettings && (
      <OrchestrationPolicySection {...policyOf} parts={ideasApart ? ["agents"] : ["agents", "tradeoff"]} />
    ),
  }

  return (
    <div className="space-y-4" data-testid="list-agents-settings">
      {sections.map(section => <React.Fragment key={section}>{drawn[section]?.()}</React.Fragment>)}
    </div>
  )
}
