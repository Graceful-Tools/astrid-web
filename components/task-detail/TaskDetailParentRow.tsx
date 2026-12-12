"use client"

/**
 * The parent-task row (ADEV-849, UI convergence audit D1).
 *
 * iOS shows a subtask's parent between its attachments and its subtasks, as a
 * labelled link back up. The link is the same one a `!task` reference renders
 * (lib/markdown.ts) and the subtask rows use, so the parent opens the same way.
 * A top-level task, or a parent the pane cannot see, renders nothing.
 */

import { useTranslations } from "@/lib/i18n/client"
import type { Task } from "@/types/task"

interface TaskDetailParentRowProps {
  task: Task
  /** Where to look the parent up. Top-level tasks only, which a parent always is. */
  tasks: Task[]
}

export function TaskDetailParentRow({ task, tasks }: TaskDetailParentRowProps) {
  const { t } = useTranslations()
  if (!task.parentTaskId) return null
  const parent = tasks.find(candidate => candidate.id === task.parentTaskId)
  if (!parent) return null

  return (
    <section className="flex items-center gap-2" aria-label={t("tasks.parentTask")} data-testid="task-detail-parent">
      <h3 className="text-sm font-medium theme-text-primary">{t("tasks.parentTask")}</h3>
      <a
        href={`/?task=${encodeURIComponent(parent.id)}`}
        className={`text-sm hover:underline truncate ${
          parent.completed ? "line-through theme-text-muted" : "theme-text-primary"
        }`}
      >
        {parent.title}
      </a>
    </section>
  )
}
