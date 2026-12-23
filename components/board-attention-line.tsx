"use client"

/**
 * Why an Inbox card needs the person it is assigned to (docs/specs/STUCK_TASK_ESCALATION.md).
 * Draws nothing unless the server escalated the task and it is still an open Inbox card.
 */
import React from "react"
import { CircleAlert } from "lucide-react"
import { useTranslations } from "@/lib/i18n/client"
import { fillMessage } from "@/components/shared/RichMessage"
import { ageLabel } from "@/lib/task-experiment-client"
import { taskAttention, type AttentionTask, type TaskAttentionReason } from "@/lib/task-attention"

const COPY_KEY: Record<TaskAttentionReason, string> = {
  agent_stalled: "tasks.board.attentionAgentStalled",
  agent_wake_capped: "tasks.board.attentionAgentWakeCapped",
  agent_question: "tasks.board.attentionAgentQuestion",
}

export function BoardAttentionLine({ task, currentUserId }: { task: AttentionTask & { assigneeId?: string | null }; currentUserId?: string }) {
  const { t } = useTranslations()
  const attention = taskAttention(task)
  if (!attention) return null
  if (attention.reason === "agent_question") {
    // A question is a short pill, for an agent's and a person's alike (ADEV-539): the assignee says
    // who it is for and the comments who asked, so the badge names neither.
    // The person it waits on is told so, with how long (ADEV-647); everyone else still sees the card is blocked.
    const waitingOnViewer = !!currentUserId && task.assigneeId === currentUserId
    const copy = waitingOnViewer
      ? fillMessage(t("tasks.board.attentionWaitingOnYou"), { age: attention.at ? ageLabel(attention.at) : "" }).replace(/ · $/, "")
      : t(COPY_KEY.agent_question)
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning"
        data-testid="board-attention-line"
        data-attention-reason={attention.reason}
      >
        <CircleAlert className="h-3 w-3 shrink-0" aria-hidden="true" />
        {copy}
      </span>
    )
  }
  if (attention.reason === "agent_stalled") {
    // Light grey with dark amber text, no icon, the same in every theme so it reads on dark ones
    // (ADEV-1118, matching the Apple apps' board.card.attention_agent_stalled). The `light` class
    // makes the pill answer as Light, as `dark` does for a surface dark in every theme.
    return (
      <span
        className="light inline-flex items-center rounded-full bg-theme-secondary px-2 py-0.5 text-xs font-medium text-warning"
        data-testid="board-attention-line"
        data-attention-reason={attention.reason}
      >
        {t(COPY_KEY.agent_stalled)}
      </span>
    )
  }
  return (
    <span
      className="flex items-center gap-1 text-xs text-warning"
      data-testid="board-attention-line"
      data-attention-reason={attention.reason}
    >
      <CircleAlert className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="sr-only">{t("tasks.board.attentionLabel")}: </span>
      <span>{fillMessage(t(COPY_KEY[attention.reason]), { age: attention.at ? ageLabel(attention.at) : "" }).replace(/ · $/, "")}</span>
    </span>
  )
}
