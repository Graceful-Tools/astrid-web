"use client"

/**
 * The task ID prefix and its rename, in Basics on the project settings screen (ADEV-430). It was in
 * list settings → Board View. Renaming is allowed after tasks exist (AWTD-1024): new tasks become
 * NEW-N and every OLD-N already written down keeps resolving.
 */
import React from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { apiCall, refusalReason } from "@/lib/api"
import { fetchProjects } from "@/lib/client-projects"
import { useTranslations } from "@/lib/i18n/client"
import {
  MAX_PROJECT_KEY_LENGTH,
  MIN_PROJECT_KEY_LENGTH,
  formatIdentifier,
  normalizeProjectKey,
} from "@/lib/task-identifier-core"

export function ProjectKeyField({ projectId }: { projectId: string }) {
  const { t } = useTranslations()
  const [currentKey, setCurrentKey] = React.useState<string | null>(null)
  const [input, setInput] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const next = normalizeProjectKey(input)
  const invalid = input !== "" && !next

  React.useEffect(() => {
    let cancelled = false
    fetchProjects()
      .then(loaded => {
        if (cancelled) return
        const key = loaded.find(project => project.id === projectId)?.key ?? null
        setCurrentKey(key)
        setInput(key ?? "")
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [projectId])

  const rename = async () => {
    if (!next || next === currentKey || busy) return
    setBusy(true)
    setError(null)
    try {
      const response = await apiCall(`/api/v1/projects/${projectId}`, { method: "PATCH", body: JSON.stringify({ key: next }) })
      const { project } = await response.json()
      setCurrentKey(project.key)
      setInput(project.key)
    } catch (failure) {
      setError(refusalReason(failure) ?? t("projectMode.keyRenameFailed"))
    } finally {
      setBusy(false)
    }
  }

  if (!currentKey) return null
  return (
    <div className="space-y-1" data-testid="project-settings-key">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={`project-key-${projectId}`} className="text-sm theme-text-primary shrink-0">
          {t("projectMode.keyLabel")}
        </Label>
        <Input
          id={`project-key-${projectId}`}
          value={input}
          onChange={event => setInput(event.target.value.toUpperCase())}
          maxLength={MAX_PROJECT_KEY_LENGTH}
          aria-invalid={invalid}
          className="h-7 w-20 font-mono text-xs"
        />
        <Button type="button" size="sm" variant="outline" className="h-7" disabled={busy || !next || next === currentKey} onClick={rename}>
          {t("projectMode.keyRename")}
        </Button>
        <span className={`text-xs ${invalid ? "text-danger" : "theme-text-muted"}`}>
          {invalid
            ? t("projectMode.keyInvalid", { min: String(MIN_PROJECT_KEY_LENGTH), max: String(MAX_PROJECT_KEY_LENGTH) })
            : next && next !== currentKey
              ? t("projectMode.keyRenameHint", { old: formatIdentifier(currentKey, 12), next: formatIdentifier(next, 12) })
              : null}
        </span>
      </div>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  )
}
