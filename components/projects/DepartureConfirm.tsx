"use client"

/**
 * Taking somebody out of a project, or leaving it (ADEV-1582, rule R5 of
 * docs/specs/PROJECT_MEMBERSHIP.md). It names the lists they lose and the ones they stay on, and
 * offers to remove them there too, for the lists the person asking may manage. astrid-core says which
 * is which.
 */
import React from "react"
import { Checkbox } from "@/components/ui/checkbox"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { fillMessage } from "@/components/shared/RichMessage"
import { useAsyncData } from "@/hooks/useAsyncData"
import type { ProjectPeopleWords } from "@/hooks/use-project-people-words"
import { apiCall } from "@/lib/api"
import { useTranslations } from "@/lib/i18n/client"
import { readDeparture } from "@/lib/project-access-note"

interface DepartureConfirmProps {
  project: { id: string; name: string }
  /** Who goes. The same person as `userId` is leaving. */
  person: { id: string; name: string }
  userId: string
  words: ProjectPeopleWords
  onCancel: () => void
  onDone: () => void
}

export function DepartureConfirm({ project, person, userId, words, onCancel, onDone }: DepartureConfirmProps) {
  const { t } = useTranslations()
  const leaving = person.id === userId
  const [alsoFromLists, setAlsoFromLists] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const { data, isError } = useAsyncData(
    () => readDeparture({ projectId: project.id, personId: person.id, userId }),
    { queryKey: `${project.id}:${person.id}` },
  )

  const failed = t("lists.membersManager.removeFailed")
  const confirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await (leaving
        ? apiCall(`/api/v1/projects/${project.id}/leave`, { method: "POST" })
        : apiCall(`/api/v1/projects/${project.id}/members/${person.id}${alsoFromLists ? "?alsoFromLists=true" : ""}`, { method: "DELETE" }))
      onDone()
    } catch (failure) {
      setError(words.refusal(failure) ?? failed)
      setBusy(false)
    }
  }

  const line = (key: string, lists: string[]) =>
    lists.length > 0 && <span className="block">{words.word(key, { lists: lists.join(", ") })}</span>
  const title = leaving ? words.word("leave.action") : words.word("remove.action", { project: project.name })

  return (
    <ConfirmDialog
      open
      testId="project-departure-confirm"
      title={title}
      detail={leaving ? fillMessage(t("lists.membershipPanel.leaveConfirm"), { name: project.name }) : person.name}
      note={data && (
        <span className="block space-y-2">
          {leaving ? line("leave.still_on", data.stillOn) : (
            <>
              {line("remove.loses_lists", data.loses)}
              {line("remove.still_on", data.alsoRemovable)}
              {data.alsoRemovable.length > 0 && (
                <label className="flex items-center gap-2 theme-text-primary">
                  <Checkbox
                    checked={alsoFromLists}
                    onCheckedChange={checked => setAlsoFromLists(checked === true)}
                    data-testid="project-departure-also-from-lists"
                  />
                  {words.word("remove.also_from_lists")}
                </label>
              )}
              {line("remove.not_removed", data.notRemovable)}
            </>
          )}
          {data.agents.length > 0 && (
            <span className="block">{words.word("remove.agents_leave", { agents: data.agents.join(", ") })}</span>
          )}
        </span>
      )}
      confirmLabel={title}
      confirmTestId="project-departure-confirm-action"
      confirmDisabled={!data}
      busy={busy}
      error={error ?? (isError ? failed : null)}
      onCancel={onCancel}
      onConfirm={() => void confirm()}
    />
  )
}
