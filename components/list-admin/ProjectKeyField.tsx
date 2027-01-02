"use client"

/**
 * The letters a project's task ids start with, and changing them (AWTD-1024): its tasks become
 * NEW-N and every OLD-N already written down keeps resolving. Drawn in the board row of a list in
 * the project, and in the project's own settings (ADEV-1684).
 */
import { useEffect, useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { apiPatch, refusalReason } from "@/lib/api"
import { useTranslations } from "@/lib/i18n/client"
import {
  MAX_PROJECT_KEY_LENGTH,
  MIN_PROJECT_KEY_LENGTH,
  formatIdentifier,
  normalizeProjectKey,
} from "@/lib/task-identifier-core"

interface ProjectKeyFieldProps {
  projectId: string
  /** As stored; nothing is drawn until it is known. */
  projectKey: string | null | undefined
}

export function ProjectKeyField({ projectId, projectKey }: ProjectKeyFieldProps) {
  const { t } = useTranslations()
  const id = useId()
  const [current, setCurrent] = useState(projectKey ?? null)
  const [typed, setTyped] = useState(projectKey ?? "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setCurrent(projectKey ?? null)
    setTyped(projectKey ?? "")
  }, [projectId, projectKey])

  const next = normalizeProjectKey(typed)
  const invalid = typed !== "" && !next
  const changed = next !== null && next !== current

  const rename = async () => {
    if (!changed || busy) return
    setBusy(true)
    setError(null)
    try {
      const { project } = await (await apiPatch(`/api/v1/projects/${projectId}`, { key: next })).json()
      setCurrent(project.key)
      setTyped(project.key)
    } catch (failure) {
      setError(refusalReason(failure) ?? t("projectMode.keyRenameFailed"))
    } finally {
      setBusy(false)
    }
  }

  if (!current) return null

  return (
    <>
      <div className="flex flex-wrap items-center gap-2" data-testid="project-key-field">
        <Label htmlFor={id} className="text-xs theme-text-muted shrink-0">{t("projectMode.keyLabel")}</Label>
        <Input
          id={id}
          value={typed}
          onChange={(event) => setTyped(event.target.value.toUpperCase())}
          maxLength={MAX_PROJECT_KEY_LENGTH}
          aria-invalid={invalid}
          className="h-7 w-20 font-mono text-xs"
        />
        <Button type="button" size="sm" variant="outline" disabled={busy || !changed} onClick={() => void rename()} className="h-7">
          {t("projectMode.keyRename")}
        </Button>
        <span className={`text-xs ${invalid ? "text-danger" : "theme-text-muted"}`}>
          {invalid
            ? t("projectMode.keyInvalid", { min: String(MIN_PROJECT_KEY_LENGTH), max: String(MAX_PROJECT_KEY_LENGTH) })
            : changed
              ? t("projectMode.keyRenameHint", { old: formatIdentifier(current, 12), next: formatIdentifier(next, 12) })
              : null}
        </span>
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
    </>
  )
}
