"use client"

/**
 * Who is on a Doing card, in one short line (ADEV-722): `In progress · 14m`, or muted
 * `Waiting to land · 14m` once the run has ended. No agent, device or session: the tap opens the
 * task at its pickup comment, which holds them. The age and liveness are core's row
 * (lib/core-rules/working-core.ts); draws nothing until the door is loaded.
 */
import React from "react"
import { Loader2 } from "lucide-react"
import { useTranslations } from "@/lib/i18n/client"
import { fillMessage } from "@/components/shared/RichMessage"
import { browserCoreRules } from "@/lib/core-rules/browser"
import { coreWorkingLine } from "@/lib/core-rules/working-core"
import { requestCommentFocus } from "@/lib/comment-focus"
import type { Task } from "@/types/task"

export function BoardWorkingLine({ task }: { task: Task }) {
  const { t } = useTranslations()
  const door = browserCoreRules()
  const line = door ? coreWorkingLine(door.runJson, task, new Date()) : null
  if (!line) return null
  const copy = fillMessage(t(line.live ? "tasks.board.workingInProgress" : "tasks.board.workingWaitingToLand"), {
    age: line.ageLabel ?? "",
  }).replace(/ · $/, "")
  return (
    <span
      className={`flex items-center gap-1 text-xs ${line.live ? "text-primary" : "text-muted-foreground"}`}
      data-testid="board-working-line"
      data-working-live={line.live ? "true" : "false"}
      // The tap bubbles to the card, which opens the task; the details then scroll to this comment.
      onClick={() => {
        if (line.commentId) requestCommentFocus(task.id, line.commentId)
      }}
    >
      {line.live ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden="true" /> : null}
      <span>{copy}</span>
    </span>
  )
}
