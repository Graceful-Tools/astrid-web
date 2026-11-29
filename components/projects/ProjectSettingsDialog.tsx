"use client"

/**
 * Project settings (ADEV-54): "I cannot see a way to edit project settings."
 * The board header opens this for the owner or a project admin. It renames the
 * project (PATCH /api/v1/projects/:id { name }, ADEV-48) and states its goals
 * and guardrails (PUT /api/v1/projects/:id/goals, ADEV-179).
 *
 * Behind `project_settings` (ADEV-435) it is a near full-screen pop-up that saves as you go
 * (ADEV-446): every field saves on blur or after a short pause, a failed save keeps what was
 * typed, and Done closes. With the flag off it is the original small dialog with Save and Cancel.
 */
import React from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  Dialog,
  DialogContent,
  DIALOG_NEAR_FULLSCREEN,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { apiPatch } from "@/lib/api"
import { cn } from "@/lib/utils"
import { renameLoadedProject } from "@/lib/client-projects"
import { useTranslations } from "@/lib/i18n/client"
import { ProjectGoalsEditor, withoutDraftIds } from "@/components/projects/ProjectGoalsEditor"
import { ProjectConnectionsSection } from "@/components/projects/ProjectConnectionsSection"
import { ProjectPolicySection } from "@/components/projects/ProjectPolicySection"
import { ProjectStatusesSection } from "@/components/projects/ProjectStatusesSection"
import { ProjectListsSection } from "@/components/projects/ProjectListsSection"
import { ProjectKeyField } from "@/components/projects/ProjectKeyField"
import { useProjectSettingsRedesign } from "@/hooks/use-project-settings-redesign"
import { useProjectGoals } from "@/hooks/use-project-goals"
import { useUserLists } from "@/hooks/use-user-lists"
import { DEFAULT_LIST_COLOR, LIST_COLOR_PALETTE } from "@/lib/brand/colors"
import { EMPTY_GOALS_AND_GUARDRAILS, type GoalsAndGuardrails } from "@/lib/goals-guardrails"

/** The order of the 2026-11-28 spec, superseded for list settings by ADEV-474 (docs/specs/PROJECT_SETTINGS.md). */
const SECTIONS = ["goals", "sources", "agents", "statuses", "lists", "basics"] as const

type AutosaveField = "name" | "description" | "color" | "goals"
type FieldSaveState = "saving" | "saved" | "failed"

interface ProjectSettingsDialogProps {
  projectId: string
  projectName: string
  /** Offered with `projectColor`; every entry point passes both so they show the same fields (ADEV-446). */
  projectDescription?: string | null
  projectColor?: string | null
  /** The project as saved, so a list can follow an edit without a reload. */
  onSaved?: (changes: { name: string; description: string | null; color: string }) => void
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function ProjectSettingsDialog({
  projectId,
  projectName,
  projectDescription,
  projectColor,
  onSaved,
  open,
  onOpenChange,
}: ProjectSettingsDialogProps) {
  const { t } = useTranslations()
  // The sectioned screen is behind the admin flag (ADEV-435); off keeps the original dialog.
  const sectioned = useProjectSettingsRedesign()
  const { lists, reload: reloadLists } = useUserLists(sectioned && open)
  const detailsOffered = projectDescription !== undefined || projectColor !== undefined
  const storedDescription = projectDescription ?? ""
  const storedColor = projectColor ?? DEFAULT_LIST_COLOR
  const [name, setName] = React.useState(projectName)
  const [description, setDescription] = React.useState(storedDescription)
  const [color, setColor] = React.useState(storedColor)
  const [saving, setSaving] = React.useState(false)
  const [failed, setFailed] = React.useState(false)
  const [goalsFailed, setGoalsFailed] = React.useState(false)
  const { state: storedGoals, save: saveGoals } = useProjectGoals(open ? projectId : null)
  const [goals, setGoals] = React.useState<GoalsAndGuardrails>(EMPTY_GOALS_AND_GUARDRAILS)
  const [goalsTouched, setGoalsTouched] = React.useState(false)

  // Save as you go: `typed` and `stored` are refs so a timer or a close always sees the latest text.
  const [fieldState, setFieldState] = React.useState<Partial<Record<AutosaveField, FieldSaveState>>>({})
  const typed = React.useRef({ name, description, color, goals })
  typed.current = { name, description, color, goals }
  const stored = React.useRef({ name: projectName, description: storedDescription.trim(), color: storedColor })
  const goalsDirty = React.useRef(false)
  const timers = React.useRef<Partial<Record<AutosaveField, ReturnType<typeof setTimeout>>>>({})

  React.useEffect(() => {
    if (open) {
      setName(projectName)
      setDescription(storedDescription)
      setColor(storedColor)
      setFailed(false)
      setGoalsFailed(false)
      setGoalsTouched(false)
      setFieldState({})
      stored.current = { name: projectName, description: storedDescription.trim(), color: storedColor }
      goalsDirty.current = false
    }
  }, [open, projectName, storedDescription, storedColor])

  React.useEffect(() => {
    const pending = timers.current
    return () => Object.values(pending).forEach(timer => clearTimeout(timer))
  }, [])

  // Load what is stored into the editor, until the person starts editing it.
  React.useEffect(() => {
    if (open && storedGoals && !goalsTouched) setGoals({ goals: storedGoals.goals, guardrails: storedGoals.guardrails })
  }, [open, storedGoals, goalsTouched])

  const markField = (field: AutosaveField, state: FieldSaveState) =>
    setFieldState(current => ({ ...current, [field]: state }))

  const saveField = async (field: AutosaveField): Promise<boolean> => {
    clearTimeout(timers.current[field])
    if (field === "goals") {
      if (!goalsDirty.current) return true
      markField("goals", "saving")
      try {
        // Blank rows are dropped by the server (lib/goals-guardrails.ts), so half-typed rows are harmless.
        await saveGoals(withoutDraftIds(typed.current.goals) as GoalsAndGuardrails)
        goalsDirty.current = false
        markField("goals", "saved")
        return true
      } catch {
        markField("goals", "failed")
        return false
      }
    }
    const value = field === "color" ? typed.current.color : typed.current[field].trim()
    const before = stored.current[field]
    if (field === "color" ? value.toLowerCase() === before.toLowerCase() : value === before) return true
    if (field === "name" && !value) return true
    markField(field, "saving")
    try {
      await apiPatch(`/api/v1/projects/${projectId}`, { [field]: value })
      stored.current = { ...stored.current, [field]: value }
      if (field === "name") renameLoadedProject(projectId, value)
      onSaved?.({ name: stored.current.name, description: stored.current.description || null, color: stored.current.color })
      markField(field, "saved")
      return true
    } catch {
      markField(field, "failed")
      return false
    }
  }

  const saveSoon = (field: AutosaveField, delay = 800) => {
    clearTimeout(timers.current[field])
    timers.current[field] = setTimeout(() => void saveField(field), delay)
  }

  // Done, Escape and a click outside all land here: save what is pending first, and stay open on a
  // failure so what was typed is not lost.
  const finish = async () => {
    const results = await Promise.all((["name", "description", "color", "goals"] as const).map(saveField))
    if (results.every(Boolean)) onOpenChange(false)
  }

  const fieldStatus = (field: AutosaveField) => {
    const state = fieldState[field]
    if (!sectioned || !state) return null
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

  const trimmed = name.trim()
  const trimmedDescription = description.trim()
  const descriptionChanged = detailsOffered && trimmedDescription !== storedDescription.trim()
  const colorChanged = detailsOffered && color.toLowerCase() !== storedColor.toLowerCase()
  const unchanged = trimmed === projectName && !descriptionChanged && !colorChanged && !goalsTouched

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!trimmed || saving) return
    if (unchanged) {
      onOpenChange(false)
      return
    }
    setSaving(true)
    setFailed(false)
    setGoalsFailed(false)
    let ok = true
    if (trimmed !== projectName || descriptionChanged || colorChanged) {
      try {
        await apiPatch(`/api/v1/projects/${projectId}`, {
          ...(trimmed !== projectName ? { name: trimmed } : {}),
          ...(descriptionChanged ? { description: trimmedDescription } : {}),
          ...(colorChanged ? { color } : {}),
        })
        if (trimmed !== projectName) renameLoadedProject(projectId, trimmed)
        onSaved?.({ name: trimmed, description: trimmedDescription || null, color })
      } catch {
        ok = false
        setFailed(true)
      }
    }
    if (goalsTouched) {
      try {
        await saveGoals(withoutDraftIds(goals) as GoalsAndGuardrails)
        setGoalsTouched(false)
      } catch {
        ok = false
        setGoalsFailed(true)
      }
    }
    setSaving(false)
    if (ok) onOpenChange(false)
  }

  const basicsFields = (
    <>
      <label className="block space-y-1 text-sm theme-text-primary">
        <span className="flex items-center justify-between">
          {t("projectMode.settingsNameLabel")}
          {fieldStatus("name")}
        </span>
        <Input
          autoFocus={!sectioned}
          value={name}
          onChange={event => {
            setName(event.target.value)
            if (sectioned) saveSoon("name")
          }}
          onBlur={() => sectioned && void saveField("name")}
          data-testid="project-settings-name"
        />
      </label>
      {detailsOffered && (
        <>
          <label className="block space-y-1 text-sm theme-text-primary">
            <span className="flex items-center justify-between">
              {t("lists.listDescription")}
              {fieldStatus("description")}
            </span>
            <Textarea
              value={description}
              onChange={event => {
                setDescription(event.target.value)
                if (sectioned) saveSoon("description")
              }}
              onBlur={() => sectioned && void saveField("description")}
              data-testid="project-settings-description"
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
                    if (sectioned) void saveField("color")
                  }}
                  className={`h-6 w-6 rounded-full ring-offset-1 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand ${color.toLowerCase() === swatch ? "ring-2 ring-brand" : ""}`}
                  style={{ backgroundColor: swatch }}
                />
              ))}
            </div>
          </div>
        </>
      )}
    </>
  )

  const goalsEditor = (
    <ProjectGoalsEditor
      value={goals}
      workByGoal={sectioned ? (storedGoals?.workByGoal ?? {}) : undefined}
      onChange={next => {
        setGoals(next)
        setGoalsTouched(true)
        goalsDirty.current = true
        typed.current = { ...typed.current, goals: next }
        if (sectioned) saveSoon("goals", 1000)
      }}
    />
  )

  return (
    <Dialog open={open} onOpenChange={next => (sectioned && !next ? void finish() : onOpenChange(next))}>
      <DialogContent
        className={sectioned ? cn(DIALOG_NEAR_FULLSCREEN, "flex flex-col gap-0 p-0") : undefined}
        data-testid="project-settings-dialog"
      >
        <form
          onSubmit={event => (sectioned ? (event.preventDefault(), void finish()) : void save(event))}
          className={sectioned ? "flex min-h-0 flex-1 flex-col" : "space-y-4"}
        >
          <DialogHeader className={sectioned ? "px-4 pb-2 pt-4 sm:px-6 sm:pt-6" : undefined}>
            <DialogTitle>{t("projectMode.settingsTitle")}</DialogTitle>
          </DialogHeader>
          {!sectioned ? (
            <>
              {basicsFields}
              <div className="max-h-96 overflow-y-auto border-t theme-border pt-3">
                <h3 className="mb-2 text-sm font-semibold theme-text-primary">{t("projectMode.goals.title")}</h3>
                {goalsEditor}
              </div>
              <div className="max-h-72 overflow-y-auto border-t theme-border pt-3 empty:hidden">
                <ProjectConnectionsSection projectId={projectId} />
              </div>
            </>
          ) : (
            <>
              <nav
                aria-label={t("projectMode.settingsSections")}
                className="flex flex-wrap gap-3 border-b theme-border px-4 pb-3 text-sm sm:px-6"
                data-testid="project-settings-nav"
              >
                {SECTIONS.map(id => (
                  <a key={id} href={`#project-settings-${id}`} className="theme-text-secondary underline-offset-2 hover:underline">
                    {t(`projectMode.settingsSection_${id}`)}
                  </a>
                ))}
              </nav>
              <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-4 sm:px-6" data-testid="project-settings-body">
                <section id="project-settings-goals" className="space-y-2" data-testid="project-settings-section-goals">
                  <h3 className="flex items-center justify-between text-sm font-semibold theme-text-primary">
                    {t("projectMode.goals.title")}
                    {fieldStatus("goals")}
                  </h3>
                  {goalsEditor}
                  <div className="space-y-2 border-t theme-border pt-3" data-testid="project-settings-judged">
                    <h4 className="text-sm font-medium theme-text-primary">{t("projectMode.judgedTitle")}</h4>
                    <ProjectPolicySection projectId={projectId} lists={lists} part="tradeoff" />
                  </div>
                </section>
                <section id="project-settings-sources" className="border-t theme-border pt-3 empty:hidden" data-testid="project-settings-section-sources">
                  <ProjectConnectionsSection projectId={projectId} />
                </section>
                <section id="project-settings-agents" className="space-y-2 border-t theme-border pt-3" data-testid="project-settings-section-agents">
                  <h3 className="text-sm font-semibold theme-text-primary">{t("projectMode.settingsSection_agents")}</h3>
                  <ProjectPolicySection projectId={projectId} lists={lists} part="agents" />
                </section>
                <section id="project-settings-statuses" className="border-t theme-border pt-3" data-testid="project-settings-section-statuses">
                  <ProjectStatusesSection projectId={projectId} />
                </section>
                <section id="project-settings-lists" className="border-t theme-border pt-3" data-testid="project-settings-section-lists">
                  <ProjectListsSection projectId={projectId} lists={lists} onChanged={() => void reloadLists()} />
                </section>
                <section id="project-settings-basics" className="space-y-4 border-t theme-border pt-3" data-testid="project-settings-section-basics">
                  <h3 className="text-sm font-semibold theme-text-primary">{t("projectMode.settingsSection_basics")}</h3>
                  {basicsFields}
                  <ProjectKeyField projectId={projectId} />
                </section>
              </div>
            </>
          )}
          {!sectioned && failed && (
            <p role="alert" className="text-xs text-danger">{t("projectMode.settingsSaveFailed")}</p>
          )}
          {!sectioned && goalsFailed && (
            <p role="alert" className="text-xs text-danger">{t("projectMode.goals.saveFailed")}</p>
          )}
          {sectioned ? (
            <DialogFooter className="border-t theme-border px-4 py-3 sm:px-6">
              <Button type="submit" data-testid="project-settings-done">
                {t("actions.done")}
              </Button>
            </DialogFooter>
          ) : (
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {t("projectMode.settingsCancel")}
              </Button>
              <Button type="submit" disabled={!trimmed || saving} data-testid="project-settings-save">
                {t("projectMode.settingsSave")}
              </Button>
            </DialogFooter>
          )}
        </form>
      </DialogContent>
    </Dialog>
  )
}
