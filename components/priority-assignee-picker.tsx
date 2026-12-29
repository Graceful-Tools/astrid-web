"use client"

import React, { useCallback, useEffect, useState } from 'react'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { Calendar as CalendarIcon, Check, ChevronRight, CircleUser, List as ListIcon, UserX } from "lucide-react"
import { allDayInstantForLocalDay, taskCalendarDay } from "@/lib/date-comparison"
import { formatDateForDisplay } from "@/lib/date-utils"
import type { Task, User } from '@/types/task'
import { isCodingAgent } from "@/lib/ai-agent-utils"
import { completionAssigneeLabel } from "@/components/completion-confirmation"
import { completionNeedsConfirmation } from "@/lib/task-leading-control"
import { priorityFillClass, priorityOutlineClass } from "@/lib/design/priority"
import { BoardStatePicker } from "@/components/board-state-picker"
import { MarkDoneQuickSetRow } from "@/components/mark-done-quick-set-row"
import { useTranslations } from "@/lib/i18n/client"
import { UnassignButton } from "@/components/unassign-button"
import { TaskFieldRow } from "@/components/task-detail/TaskFieldRow"
import { PriorityRowIcon } from "@/components/task-detail/TaskDetailPriorityRow"
import { QuickAddListMenu } from "@/components/quick-add-list-menu"
import type { QuickAddListPicker } from "@/lib/quick-add"
import { apiGet } from "@/lib/api"
import { PriorityPicker } from "@/components/ui/priority-picker"
import { PersonChoice } from "@/components/person-choice"
import { assignableUsersUrl, isAssignable, offerableUsers, sortAssignableUsers, type AssignableUser } from "@/lib/assignable-users"

interface PriorityAssigneePickerProps {
  isOpen: boolean
  onClose: () => void
  onSelect: (priority: number, assignee: User | null) => void
  selectedPriority: number
  selectedAssignee: User | null
  /**
   * The task's `assigneeId` — what "is this yours?" is decided by (ADEV-71).
   * `selectedAssignee` is the loaded user, there to show a face and a name; a
   * task whose user has not loaded still belongs to whoever this id says. Left
   * out (quick add, which completes nothing), the sheet falls back to that user.
   */
  assigneeId?: string | null
  availableUsers: User[]
  currentUser?: User
  /**
   * The viewer, for callers that hold only an id.
   *
   * The task row has a session id and no `User` row to pass, and this sheet
   * needs the viewer to know whether completing means finishing SOMEBODY ELSE'S
   * work (AWTD-877). Read together with `currentUser`, never instead of it.
   */
  currentUserId?: string | null
  taskId?: string
  listIds?: string[]
  /**
   * Board-state columns to offer, from `boardColumnsFor(project)` — inbox, the
   * user's states, any project custom states, and done (task ffa5bbb5).
   *
   * OPTIONAL, and absent means no state section. mobile-quick-add opens this
   * picker for a task that does not exist yet: no id, no board, nothing to
   * move. Offering the move there would be a lie.
   *
   * Never build this list locally. Status is a state on the task with
   * per-project custom states (AWTD-562), so a hardcoded ready/doing/waiting
   * would be wrong on exactly the boards that have custom ones.
   *
   * Typed structurally rather than as BoardColumn because the project board
   * builds richer columns of its own (ProjectBoardColumn, carrying the backing
   * status list) and the only thing this sheet needs from either is an id and a
   * name. A cast at that call site would have hidden a real difference.
   */
  statusColumns?: readonly { id: string; name: string }[]
  /** The task's current column, from `taskColumnId(task)`. */
  selectedColumnId?: string
  /**
   * Whether the task repeats, so the "Mark as done" row's checkbox is the one
   * the task row draws (ADEV-148): the repeat arrows, not the square.
   */
  repeating?: boolean
  /** Receives a column id suitable for `resolveColumnMove`. */
  onStatusSelect?: (columnId: string) => void
  /** Present with onToggleComplete to offer completion. */
  completed?: boolean
  /**
   * Complete or reopen. For a task on a board, someone else's or an unassigned
   * one this is the route to completion — the leading control opens this sheet
   * instead of completing — so it has to work in both directions.
   */
  onToggleComplete?: () => void
  /**
   * Offer the one-tap × that clears every assignee (AWTD-1637, iOS AITD-650):
   * shown while `task` holds anyone, primary or not; `apply` receives the task
   * with nobody on it. Absent means no × — quick add has no task to unassign.
   */
  unassign?: { task: Task; apply: (cleared: Task) => void }
  /**
   * `quickAdd` is the sheet a composer opens for a task that does not exist yet (ADEV-930, iOS
   * ADEV-927 is the design, astrid-core CONTRACTS D78): rows List, Who, Priority, each drawn as the
   * task details draw that field — its mark on the left, the choices to the right. The default
   * `task` layout is the sheet a task row opens.
   */
  layout?: 'task' | 'quickAdd'
  /** quickAdd only: the List row, in a project with more than one list. Picking keeps the sheet open. */
  listRow?: QuickAddListPicker & { selectedListId: string }
  /** quickAdd only: the Due row (ADEV-960), an all-day date. Both props, or no row. */
  dueDate?: Date | null
  onDueDateChange?: (due: Date | null) => void
}

/** `YYYY-MM-DD` of a local calendar day, the value an `<input type="date">` takes. */
function localDayValue(day: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`
}

/** A person row in the sheet: the chosen one is outlined in the accent, as the apps draw it (ADEV-1127). */
function assigneeRowClass(selected: boolean): string {
  return `picker-row w-full flex items-center px-3 rounded-lg border-2 transition-colors ${
    selected ? 'border-brand bg-theme-surface' : 'border-transparent hover:bg-theme-hover'
  }`
}

/** Nobody assigned: a crossed-out person in a circle, the apps' mark (ADEV-1127). */
function UnassignedMark() {
  return (
    <div
      data-testid="unassigned-icon"
      className="w-9 h-9 shrink-0 rounded-full border-2 border-theme-strong flex items-center justify-center text-theme-muted"
    >
      <UserX className="w-4 h-4" aria-hidden="true" />
    </div>
  )
}

export function PriorityAssigneePicker({
  isOpen,
  onClose,
  onSelect,
  selectedPriority,
  selectedAssignee,
  assigneeId,
  availableUsers,
  currentUser,
  currentUserId,
  taskId,
  listIds,
  statusColumns,
  selectedColumnId,
  onStatusSelect,
  completed,
  onToggleComplete,
  unassign,
  repeating = false,
  layout = 'task',
  listRow,
  dueDate,
  onDueDateChange,
}: PriorityAssigneePickerProps) {
  const { t, locale } = useTranslations()
  const [tempPriority, setTempPriority] = useState(selectedPriority)
  const [tempAssignee, setTempAssignee] = useState<User | null>(selectedAssignee)
  /** The people list folds out behind the assignee row, as iOS draws it (ADEV-977). */
  const [assigneesOpen, setAssigneesOpen] = useState(false)
  const [fetchedUsers, setFetchedUsers] = useState<(User & { isAIAgent?: boolean })[]>([])
  /**
   * The request whose answer `fetchedUsers` holds. A List row pick changes whose members are
   * offered, so the fetch is per task and list; an answer for a list no longer picked is dropped
   * (ADEV-934).
   */
  const [fetchedKey, setFetchedKey] = useState<string | null>(null)
  const listKey = listIds?.join(',') ?? ''
  const fetchKey = `${taskId ?? ''}|${listKey}`
  const hasFetched = fetchedKey === fetchKey
  /**
   * Completing a task that is not yours asks first (AWTD-877, widened to
   * unassigned tasks by ADEV-56). Jon: "show confirmation before completing a
   * task that isn't [assigned to me] (including unassigned)."
   *
   * The sheet IS the question (ADEV-71, matching iOS ADEV-79). It used to show a
   * Complete button that opened a second "Complete this task?" dialog: checkbox,
   * Complete, confirm — three taps. Jon: "Tap the checkbox. It confirms.
   * Completes. Done." So for a task that is not yours the sheet's "Mark as
   * done" row says whose it is, and tapping that row completes (ADEV-823: the
   * same row as for your own task, no separate Complete / Cancel). The leading
   * control's tap that opened the sheet is the first of two.
   *
   * Decided HERE rather than by each caller, because this sheet is the route to
   * completion for someone else's task, an unassigned one and a board's on
   * every surface — a row, task details and a board card all open it.
   *
   * The task's OWN assignee, not the sheet's unsaved `tempAssignee`: reassigning
   * and completing in one visit still finishes the work of whoever holds it now.
   *
   * Reopening never asks. The rule is about finishing work, and undoing a
   * completion takes nothing away from the person it belongs to.
   */
  const holderId = assigneeId !== undefined ? assigneeId : selectedAssignee?.id
  const asksBeforeCompleting = completionNeedsConfirmation({
    assigneeId: holderId,
    currentUserId: currentUser?.id ?? currentUserId,
    completed,
  })

  // Fetch list members and AI agents when the picker opens, and again when the list changes.
  useEffect(() => {
    if (!isOpen) {
      setFetchedKey(null)
      return
    }
    let current = true
    apiGet(assignableUsersUrl({ taskId, listIds: listKey ? listKey.split(',') : null, includeAIAgents: true }))
      .then(res => res.json())
      .then(data => {
        if (!current) return
        setFetchedUsers(data.users || [])
        setFetchedKey(fetchKey)
      })
      .catch(err => console.error('Failed to fetch users:', err))
    return () => {
      current = false
    }
  }, [isOpen, taskId, listKey, fetchKey])

  // Sync temp state when picker opens
  useEffect(() => {
    if (isOpen) {
      setTempPriority(selectedPriority)
      setTempAssignee(selectedAssignee)
    } else {
      setAssigneesOpen(false)
    }
  }, [isOpen, selectedPriority, selectedAssignee])

  // Handle priority selection - immediately apply and close
  const handlePrioritySelect = useCallback((priority: number) => {
    setTempPriority(priority)
    onSelect(priority, tempAssignee)
  }, [onSelect, tempAssignee])

  // Handle assignee selection - immediately apply and close
  const handleAssigneeSelect = useCallback((user: User | null) => {
    setTempAssignee(user)
    onSelect(tempPriority, user)
  }, [onSelect, tempPriority])

  // Use fetched users (list members + AI agents) if available, fallback to availableUsers
  const allUsers = React.useMemo(() => {
    // If we have fetched users from API, use those (they're list-specific)
    if (hasFetched && fetchedUsers.length > 0) {
      return fetchedUsers
    }
    // Until the answer arrives, or if it fails, the caller's people. Not its agents: only the
    // answer knows which of them the viewer turned Off (ADEV-1468).
    return availableUsers.filter(user => !user.isAIAgent)
  }, [hasFetched, fetchedUsers, availableUsers])

  // Agents first, then the viewer, then by name (lib/assignable-users.ts).
  const sortedUsers = sortAssignableUsers(offerableUsers(allUsers as AssignableUser[]), currentUser?.id) as (User & AssignableUser)[]

  // The portal to document.body and the click containment (Jon, 2026-08-18; task 465e71e6)
  // live in BottomSheet.
  const priorityButtons = (
    <PriorityPicker
      variant="sheet"
      value={tempPriority}
      onChange={handlePrioritySelect}
      choiceLabel={priority => t('tasks.priorityLevel', { level: String(priority) })}
    />
  )

  const assigneeList = (
    <div className={layout === 'quickAdd' ? 'max-h-[45vh] overflow-y-auto space-y-1' : 'max-h-48 overflow-y-auto -mx-4 px-4 space-y-1'}>
      {/* Unassigned option */}
      <button
        type="button"
        onClick={() => handleAssigneeSelect(null)}
        className={assigneeRowClass(tempAssignee === null)}
      >
        <UnassignedMark />
        <div className="flex-1 text-left">
          <div className="text-sm font-medium text-theme-primary">{t('tasks.unassigned')}</div>
        </div>
        {tempAssignee === null && (
          <Check className="w-5 h-5 text-brand shrink-0" />
        )}
      </button>

      {/* User list */}
      {sortedUsers.map((user) => {
        const isSelected = tempAssignee?.id === user.id
        // ADEV-414: an agent with no connection cannot be given tasks.
        if (!isAssignable(user)) {
          return (
            <div key={user.id} className="picker-row w-full flex items-center px-3 rounded-lg opacity-80">
              <PersonChoice user={user} size="sheet" />
            </div>
          )
        }
        return (
          <button
            key={user.id}
            type="button"
            onClick={() => handleAssigneeSelect(user)}
            className={assigneeRowClass(isSelected)}
          >
            <PersonChoice
              user={user}
              size="sheet"
              detail={user.isAIAgent ? t('profilePage.aiAgent') : user.id === currentUser?.id ? t('tasks.assigneeYou') : user.email}
            />
            {isSelected && (
              <Check className="w-5 h-5 text-brand shrink-0" />
            )}
          </button>
        )
      })}
    </div>
  )

  const quickAddRows = (
    <div className="space-y-4 px-4 pb-4">
      {listRow && listRow.choices.length > 1 && (
        <>
          <TaskFieldRow label={t('lists.list')} icon={<ListIcon className="w-4 h-4" />}>
            <QuickAddListMenu
              choices={listRow.choices}
              selectedListId={listRow.selectedListId}
              onPick={listRow.onPick}
              label={t('lists.list')}
            />
          </TaskFieldRow>
          <div className="h-px bg-theme-active" />
        </>
      )}
      <TaskFieldRow label={t('tasks.assignee')} icon={<CircleUser className="w-4 h-4" />} align="start">
        {assigneeList}
      </TaskFieldRow>
      <div className="h-px bg-theme-active" />
      <TaskFieldRow label={t('tasks.priority')} icon={<PriorityRowIcon />}>
        {priorityButtons}
      </TaskFieldRow>
      {onDueDateChange && (
        <>
          <div className="h-px bg-theme-active" />
          <TaskFieldRow label={t('tasks.dueDate')} icon={<CalendarIcon className="w-4 h-4" />}>
            <div className="flex items-center gap-2">
              {/* The browser's own empty date box says nothing, so the field is drawn here and the
                  real input lies over it, invisible, to take the tap and the keyboard. */}
              <div className="relative min-w-0 flex-1 focus-within:ring-2 focus-within:ring-brand rounded-lg">
                <div
                  data-testid="quick-add-due-date-display"
                  className={`w-full h-11 rounded-lg border theme-border px-3 flex items-center text-sm ${
                    dueDate ? 'text-theme-primary' : 'text-theme-muted'
                  }`}
                >
                  {formatDateForDisplay(dueDate ?? null, true, { locale, t })}
                </div>
                <input
                  type="date"
                  data-testid="quick-add-due-date"
                  aria-label={t('tasks.dueDate')}
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  value={dueDate ? localDayValue(taskCalendarDay(dueDate, true)) : ''}
                  onClick={(event) => {
                    try { event.currentTarget.showPicker?.() } catch { /* not allowed here: the field still takes typing */ }
                  }}
                  onChange={(event) => {
                    const picked = event.target.value // YYYY-MM-DD, '' when cleared
                    if (!picked) return onDueDateChange(null)
                    const [year, month, day] = picked.split('-').map(Number)
                    onDueDateChange(allDayInstantForLocalDay(new Date(year, month - 1, day)))
                  }}
                />
              </div>
              {dueDate && (
                <button
                  type="button"
                  onClick={() => onDueDateChange(null)}
                  className="text-xs text-brand hover:underline"
                >
                  {t('actions.clear')}
                </button>
              )}
            </div>
          </TaskFieldRow>
        </>
      )}
    </div>
  )

  const sheet = (
    <BottomSheet open={isOpen} onClose={onClose} testId="priority-assignee-sheet">
      <div>

          {layout === 'quickAdd' ? quickAddRows : (
          <>
            {/* Priority: no heading, as on iOS (ADEV-977). */}
            <div className="px-4 pb-4">{priorityButtons}</div>

            {/* Assignee: one row; the people list folds out behind it, the × clears. */}
            <div className="px-4 pb-4">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="assignee-row"
                  aria-expanded={assigneesOpen}
                  aria-label={t('tasks.assignee')}
                  onClick={() => setAssigneesOpen(open => !open)}
                  className="picker-row flex min-w-0 flex-1 items-center gap-3 rounded-lg bg-theme-hover px-3"
                >
                  {tempAssignee ? (
                    <PersonChoice user={tempAssignee as AssignableUser} size="sheet" />
                  ) : (
                    <>
                      <UnassignedMark />
                      <div className="flex-1 text-left text-sm font-medium text-theme-primary">{t('tasks.unassigned')}</div>
                    </>
                  )}
                  <ChevronRight
                    className={`w-5 h-5 shrink-0 text-theme-muted transition-transform ${assigneesOpen ? 'rotate-90' : ''}`}
                    aria-hidden="true"
                  />
                </button>
                {unassign && (
                  <UnassignButton
                    task={unassign.task}
                    onUnassign={cleared => {
                      setTempAssignee(null)
                      unassign.apply(cleared)
                      onClose()
                    }}
                  />
                )}
              </div>
              {assigneesOpen && <div className="mt-3">{assigneeList}</div>}
            </div>

            <div className="h-px bg-theme-active" />

            {/* Board State Section — only when the caller has a task to move. */}
            {statusColumns && statusColumns.length > 0 && onStatusSelect && (
              <>
                <div className="px-4 py-4">
                  <h3
                    className="text-sm font-medium text-theme-muted mb-3"
                    id="task-options-board-state"
                  >
                    {t('tasks.boardState')}
                  </h3>
                  <BoardStatePicker
                    columns={statusColumns}
                    selectedColumnId={selectedColumnId}
                    onSelect={onStatusSelect}
                    ariaLabelledBy="task-options-board-state"
                  />
                </div>
                <div className="h-px bg-theme-active" />
              </>
            )}

            {/* Complete / reopen — the route to completion for a task on a
                board, unassigned, or assigned to somebody else. For a task that
                is not yours it is the confirmation itself (ADEV-71): the same
                row, saying whose it is (ADEV-823). */}
            {onToggleComplete && (
              <>
                <div className="px-4 py-4">
                  <MarkDoneQuickSetRow
                    priority={tempPriority}
                    completed={Boolean(completed)}
                    repeating={repeating}
                    note={
                      !asksBeforeCompleting
                        ? undefined
                        : holderId
                          ? t('tasks.confirmCompleteAssigned', { name: completionAssigneeLabel(holderId, selectedAssignee) ?? '' })
                          : t('tasks.confirmCompleteUnassigned')
                    }
                    onToggleComplete={onToggleComplete}
                  />
                </div>
              </>
            )}
          </>
          )}

      </div>
    </BottomSheet>
  )

  return sheet
}

export default PriorityAssigneePicker
