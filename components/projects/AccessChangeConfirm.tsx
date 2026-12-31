"use client"

/**
 * The confirm before a project change that gives or takes access (ADEV-1582, rule R6 of
 * docs/specs/PROJECT_MEMBERSHIP.md): a list leaving a project, a project being deleted. The caller's
 * own ConfirmDialog, with who gains or loses access under it. Nothing can be confirmed until that is
 * known. Without the `project_members` flag it is the plain dialog.
 */
import React from "react"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { useFeatureFlags } from "@/contexts/feature-flag-context"
import { useAsyncData } from "@/hooks/useAsyncData"
import { useProjectPeopleWords } from "@/hooks/use-project-people-words"
import { useTranslations } from "@/lib/i18n/client"
import { PROJECT_MEMBERS_FEATURE_KEY } from "@/lib/project-members-shared"
import type { AccessQuestion, NamedAccessChange } from "@/lib/project-access-note"

type ConfirmProps = React.ComponentProps<typeof ConfirmDialog>

const keyOf = (question: AccessQuestion | null) =>
  !question ? "" : question.kind === "delete" ? `delete:${question.projectId}` : `move:${question.list.id}:${question.toProjectId ?? ""}`

/** Who gains and loses access, read when `question` is asked. */
export function useAccessChange(question: AccessQuestion | null, onAnswer?: (change: NamedAccessChange) => void) {
  return useAsyncData(
    async signal => {
      const { readAccessChange } = await import("@/lib/project-access-note")
      return readAccessChange(question!, signal)
    },
    { queryKey: keyOf(question), skip: !question, onSuccess: onAnswer },
  )
}

/** The lines under a confirm, each on its own line. */
export function AccessLines({ lines }: { lines: string[] }) {
  return lines.map(line => (
    <span key={line} className="block theme-text-primary" data-testid="access-change-line">
      {line}
    </span>
  ))
}

export function AccessChangeConfirm({ question, note, error, ...confirm }: ConfirmProps & { question: AccessQuestion }) {
  const { t } = useTranslations()
  const enabled = useFeatureFlags().isEnabled(PROJECT_MEMBERS_FEATURE_KEY) && confirm.open
  const { data, isLoading, isError } = useAccessChange(enabled ? question : null)
  const words = useProjectPeopleWords(enabled)
  const lines = enabled && data && words.ready ? words.accessLines(data) : []
  const unknown = t(question.kind === "delete" ? "projectMode.deleteProjectFailed" : "projectMode.projectMoveFailed")

  return (
    <ConfirmDialog
      {...confirm}
      note={lines.length > 0 ? <><AccessLines lines={lines} />{note}</> : note}
      error={error ?? (enabled && isError ? unknown : null)}
      confirmDisabled={enabled && (isLoading || !data || !words.ready)}
    />
  )
}
