"use client"

import React from "react"
import { ListGlyph } from "@/components/list-glyph"
import { TaskLeadingControl } from "@/components/task-leading-control"
import { PublicTaskCopyButton } from "@/components/public-task-copy-button"
import { shouldHideTaskWhen } from "@/lib/public-list-utils"
import { browserComposerCore, browserCoreRules } from "@/lib/core-rules/browser"
import { formatDateForDisplay } from "@/lib/date-utils"
import { agentClaimLiveness } from "@/lib/agent-claim-liveness"
import { isCanceled } from "@/lib/closed-reason"
import { chipLabelText, listsShownOnRow, splitTaskLists } from "@/lib/list-flavors"
import { useTranslations } from "@/lib/i18n/client"
import { boardStatusClass, boardStatusNameKey, type TaskBoardStatus } from "@/lib/task-board-status"
import { formatClockTime } from "@/lib/i18n/date-format"
import type { Task, TaskList } from "@/types/task"
import { Tag } from "lucide-react"

/**
 * Does the row offer Copy instead of its status control (ADEV-1337)? astrid-core's `copyOnly`: the
 * task is in a public list this person may not edit. Owners, admins and members keep the control,
 * as on iOS. False when core cannot answer or nobody is signed in: the server decides. The question
 * is built in the lazily loaded adapter, to keep it off the first load.
 */
function isCopyOnlyTask(task: Task, userId?: string | null, openList?: TaskList | null): boolean {
  const door = browserCoreRules()
  return Boolean(userId && door && browserComposerCore()?.askCopyOnlyThroughCore(door.runJson, task, userId, openList))
}

/** A row shows this many chips, then "+N" (ADEV-835, audit L10). */
const ROW_CHIP_LIMIT = 2

export interface TaskRowContentProps {
  task: Task
  currentUserId?: string
  isSelected?: boolean
  isMobile?: boolean
  onToggleComplete: () => void
  onCopyPublic: () => void
  /** Open the options popover; the leading control decides when a tap does
   *  (lib/task-leading-control.ts `leadingControlOpensOptions`). */
  onOpenOptions?: () => void
  /** The task's list is on a project board: tap opens the options popover
   *  (task 036ef139). */
  onBoard?: boolean
  /** Task id to show, muted, in the metadata row with the due time and the list
   *  pills (AWTD-1017, moved off the title line by AWTD-1170). The caller decides
   *  with shouldShowTaskIdentifier — only board cards pass one. */
  identifier?: string | null
  /** The list being viewed; its chip is not repeated on every row (AWTD-1025). */
  currentListId?: string | null
  /** That list itself, for whether this person may only copy the task (ADEV-1337). */
  openList?: TaskList | null
  /** The task's board column, drawn as a coloured pill after the due date —
   *  LIST rows only (AWTD-1582). A board card never passes one: its column
   *  header already says it. */
  boardStatus?: TaskBoardStatus | null
  /** Drawn directly under the title. Board Done cards pass their completed-on
   *  pill (components/board-completed-on-pill.tsx). A slot, not a date, so the
   *  pill's code stays in the lazily loaded board chunks (initial-JS budget). */
  belowTitle?: React.ReactNode
  /** Status notes drawn inline in the metadata row, after the id and before the
   *  date: the completed-on pill, the question pill, the working note and the
   *  escalation note (ADEV-743/744). Never below the card. */
  inlineStatus?: React.ReactNode
}

export function TaskRowContent({
  task,
  currentUserId,
  isSelected,
  isMobile,
  onToggleComplete,
  onCopyPublic,
  onOpenOptions,
  onBoard,
  identifier,
  currentListId,
  openList,
  boardStatus,
  belowTitle,
  inlineStatus,
}: TaskRowContentProps) {
  const { t, locale } = useTranslations()
  // Split memberships once: lists are destinations, labels are tags
  // (task 60f5849d).
  const { lists: domainLists, labels } = splitTaskLists(
    listsShownOnRow((task.lists || []).filter(list => list != null), currentListId)
  )
  const boardStatusName = boardStatus
    ? boardStatus.boardName ?? t(boardStatusNameKey(boardStatus.kind) ?? "")
    : null
  return (
    <>
      {isCopyOnlyTask(task, currentUserId, openList) ? (
        <PublicTaskCopyButton onCopy={onCopyPublic} />
      ) : (
        <TaskLeadingControl
          assigneeId={task.assigneeId}
          currentUserId={currentUserId}
          assignee={task.assignee}
          liveness={agentClaimLiveness(task)}
          completed={task.completed}
          priority={task.priority}
          repeating={task.repeating !== 'never'}
          onToggleComplete={onToggleComplete}
          onOpenOptions={onOpenOptions}
          onBoard={onBoard}
        />
      )}
      <div className="flex-1 min-w-0">
        {/* Size and weight are type.<density>.row-title, in .task-title (ADEV-835). */}
        <div className={`task-title ${
          task.completed
            ? "task-title-completed theme-text-muted"
            : isSelected
              ? "theme-text-selected"
              : "theme-text-primary"
        }`}>
          {task.title}
          {/* Canceled tasks are visually distinct from finished ones (task
              11042ae3). Nothing renders when closedReason is null, which is
              every task that was simply completed. */}
          {isCanceled(task) && (
            <span className="ml-2 align-middle rounded px-1.5 py-0 text-xs theme-text-muted border theme-border">
              {t("tasks.wontDoChip")}
            </span>
          )}
        </div>

        {belowTitle}

        {(identifier || inlineStatus || (task.dueDateTime && !shouldHideTaskWhen(task)) || boardStatusName || domainLists.length > 0 || labels.length > 0) && (
          <div className="row-meta-line flex flex-wrap items-center gap-x-2 gap-y-1">
            {identifier && (
              <span className="text-xs font-mono theme-text-muted shrink-0">{identifier}</span>
            )}
            {inlineStatus}
            {task.dueDateTime && !shouldHideTaskWhen(task) && (
              <div className={`${onBoard ? "text-xs" : "task-row-due"} theme-text-muted shrink-0`}>
                {formatDateForDisplay(new Date(task.dueDateTime), task.isAllDay, { locale, t })}
                {!task.isAllDay && ` ${formatClockTime(new Date(task.dueDateTime), locale)}`}
              </div>
            )}
            {boardStatus && boardStatusName && (
              <span
                className={`text-xs ${boardStatusClass(boardStatus.kind)}`}
                data-testid={`task-row-board-status-${boardStatus.kind}`}
              >
                {boardStatusName}
              </span>
            )}
            <div className="flex flex-wrap gap-1 min-w-0 flex-1">
              {/* Labels and lists are both the neutral chip, two of them and
                  then "+N", on every width, as on iOS and the Mac (ADEV-835,
                  audit L9/L10). A label keeps its colour on its tag glyph. */}
              {labels.slice(0, ROW_CHIP_LIMIT).map((label) => (
                <div
                  key={label.id}
                  data-testid="task-row-label-chip"
                  className="row-chip flex items-center gap-1 theme-bg-secondary theme-border"
                >
                  <Tag aria-hidden className="w-3 h-3 shrink-0" style={{ color: label.color }} />
                  <span className="theme-text-secondary whitespace-nowrap">{chipLabelText(label.name)}</span>
                </div>
              ))}
              {domainLists.slice(0, Math.max(0, ROW_CHIP_LIMIT - labels.length)).map((list) => (
                <div
                  key={list.id}
                  data-testid="task-row-list-chip"
                  className="row-chip flex items-center gap-1 theme-bg-secondary theme-border"
                >
                  <ListGlyph list={list} className="w-3 h-3 shrink-0" />
                  <span className="theme-text-secondary whitespace-nowrap">{chipLabelText(list.name)}</span>
                </div>
              ))}
              {labels.length + domainLists.length > ROW_CHIP_LIMIT && (
                <span className="text-xs theme-text-muted">+{labels.length + domainLists.length - ROW_CHIP_LIMIT}</span>
              )}
            </div>
          </div>
        )}
      </div>
    </>
  )
}
