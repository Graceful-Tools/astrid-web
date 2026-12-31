"use client"

/**
 * Moving a list into a project, from every place that offers it (ADEV-1582): list settings, a sidebar
 * row's menu, a drop on a project's header, and the project's own dialog. Its people get the list, so
 * the move names them and asks first (rule R6). When nobody gains or loses access there is nothing to
 * agree to, and the move happens at once, as it does without the `project_members` flag.
 */
import React from "react"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { AccessLines, useAccessChange } from "@/components/projects/AccessChangeConfirm"
import { useFeatureFlags } from "@/contexts/feature-flag-context"
import { useProjectPeopleWords } from "@/hooks/use-project-people-words"
import { useToast } from "@/hooks/use-toast"
import { useTranslations } from "@/lib/i18n/client"
import { PROJECT_MEMBERS_FEATURE_KEY } from "@/lib/project-members-shared"
import type { NamedAccessChange } from "@/lib/project-access-note"

interface Move {
  list: { id: string; name?: string | null; privacy?: string | null; publicListType?: string | null; listType?: string | null }
  project: { id: string; name: string }
}

const affectsNobody = ({ gains, loses }: NamedAccessChange) => gains.length + loses.length === 0

/** `ask(move)` moves the list, after a question where there is one; draw `confirm` anywhere. */
export function useMoveIntoProject(onMove: (move: Move) => void) {
  const enabled = useFeatureFlags().isEnabled(PROJECT_MEMBERS_FEATURE_KEY)
  const [asking, setAsking] = React.useState<Move | null>(null)
  return {
    ask: (move: Move) => (enabled ? setAsking(move) : onMove(move)),
    asking,
    confirm: asking ? <MoveIntoProjectConfirm move={asking} onMove={onMove} onClose={() => setAsking(null)} /> : null,
  }
}

function MoveIntoProjectConfirm({ move, onMove, onClose }: { move: Move; onMove: (move: Move) => void; onClose: () => void }) {
  const { t } = useTranslations()
  const { toast } = useToast()
  const words = useProjectPeopleWords(true)
  const go = () => {
    onClose()
    onMove(move)
  }
  const { data, isError } = useAccessChange(
    { kind: "move", list: move.list, toProjectId: move.project.id },
    change => { if (affectsNobody(change)) go() },
  )

  React.useEffect(() => {
    if (!isError) return
    toast({ title: t("projectMode.projectMoveFailed"), variant: "destructive" })
    onClose()
    // Said once, when the read fails.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isError])

  if (!data || affectsNobody(data) || !words.ready) return null
  return (
    <ConfirmDialog
      open
      testId="move-into-project-confirm"
      title={t("projectMode.moveToProject")}
      detail={`${move.list.name ?? ""} → ${move.project.name}`}
      note={<AccessLines lines={words.accessLines(data)} />}
      confirmLabel={t("actions.confirm")}
      confirmTestId="move-into-project-confirm-action"
      destructive={false}
      onCancel={onClose}
      onConfirm={go}
    />
  )
}
