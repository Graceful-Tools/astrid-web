"use client"

import React, { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import Link from "next/link"
import { Check } from "lucide-react"
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar"
import type { Task, User } from '@/types/task'
import { isCodingAgent } from "@/lib/ai-agent-utils"
import { completionAssigneeLabel } from "@/components/completion-confirmation"
import { completionNeedsConfirmation } from "@/lib/task-leading-control"
import { priorityFillClass, priorityOutlineClass } from "@/lib/design/priority"
import { BoardStatePicker } from "@/components/board-state-picker"
import { MarkDoneQuickSetRow } from "@/components/mark-done-quick-set-row"
import { useTranslations } from "@/lib/i18n/client"
import { UnassignButton } from "@/components/unassign-button"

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
   * Quick add's list row, the first row of the iOS sheet (ADEV-930): which list
   * the new task goes to. Offered only with `onListSelect`; a task that already
   * exists moves lists elsewhere, so every other caller leaves it out.
   */
  lists?: readonly { id: string; name: string; color?: string | null }[]
  /** The chosen list's id, or "" when the task joins no list (My Tasks). */
  selectedListId?: string
  onListSelect?: (listId: string) => void
}

// Colours come from the design tokens (lib/design/priority.ts): one per
// priority, the same the row's leading control draws.
const PRIORITY_OPTIONS = [
  { value: 0, label: '○' },
  { value: 1, label: '!' },
  { value: 2, label: '!!' },
  { value: 3, label: '!!!' },
] as const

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
  lists,
  selectedListId,
  onListSelect,
}: PriorityAssigneePickerProps) {
  const { t } = useTranslations()
  const [tempPriority, setTempPriority] = useState(selectedPriority)
  const [tempAssignee, setTempAssignee] = useState<User | null>(selectedAssignee)
  const [isClosing, setIsClosing] = useState(false)
  const [fetchedUsers, setFetchedUsers] = useState<(User & { isAIAgent?: boolean })[]>([])
  const [isLoadingUsers, setIsLoadingUsers] = useState(false)
  const [hasFetched, setHasFetched] = useState(false)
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

  // Fetch list members and AI agents when picker opens
  useEffect(() => {
    if (isOpen && !hasFetched && !isLoadingUsers) {
      setIsLoadingUsers(true)
      const params = new URLSearchParams({ q: '', includeAIAgents: 'true' })
      if (taskId) params.append('taskId', taskId)
      if (listIds && listIds.length > 0) params.append('listIds', listIds.join(','))

      fetch(`/api/v1/users/search?${params.toString()}`)
        .then(res => res.json())
        .then(data => {
          setFetchedUsers(data.users || [])
          setHasFetched(true)
        })
        .catch(err => console.error('Failed to fetch users:', err))
        .finally(() => setIsLoadingUsers(false))
    }
  }, [isOpen, taskId, listIds, hasFetched, isLoadingUsers])

  // Reset fetch state when picker closes
  useEffect(() => {
    if (!isOpen) {
      setHasFetched(false)
    }
  }, [isOpen])

  // Sync temp state when picker opens
  useEffect(() => {
    if (isOpen) {
      setTempPriority(selectedPriority)
      setTempAssignee(selectedAssignee)
      setIsClosing(false)
    }
  }, [isOpen, selectedPriority, selectedAssignee])

  // Handle close with animation
  const handleClose = useCallback(() => {
    setIsClosing(true)
    setTimeout(() => {
      onClose()
      setIsClosing(false)
    }, 200)
  }, [onClose])

  /*
   * Escape dismisses (PR #1321 review, ADEV-823). The backdrop is aria-hidden
   * and not focusable, and once the Cancel button left the "Mark as done" row
   * nothing else in the sheet closed it from a keyboard.
   */
  useEffect(() => {
    if (!isOpen || isClosing) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') handleClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [isOpen, isClosing, handleClose])

  // Handle backdrop click
  const handleBackdropClick = useCallback((e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      handleClose()
    }
  }, [handleClose])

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

  // Get initials for avatar fallback
  const getInitials = (name?: string | null, email?: string) => {
    if (name) {
      return name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2)
    }
    return email?.charAt(0).toUpperCase() || '?'
  }

  // Use fetched users (list members + AI agents) if available, fallback to availableUsers
  const allUsers = React.useMemo(() => {
    // If we have fetched users from API, use those (they're list-specific)
    if (hasFetched && fetchedUsers.length > 0) {
      return fetchedUsers
    }
    // Fallback to prop-based users (for backwards compatibility)
    return availableUsers
  }, [hasFetched, fetchedUsers, availableUsers])

  // Sort users: AI agents first, then current user, then alphabetically
  const sortedUsers = [...allUsers].sort((a, b) => {
    // AI agents first
    const aIsAI = (a as User & { isAIAgent?: boolean }).isAIAgent
    const bIsAI = (b as User & { isAIAgent?: boolean }).isAIAgent
    if (aIsAI && !bIsAI) return -1
    if (!aIsAI && bIsAI) return 1

    // Current user next
    if (a.id === currentUser?.id) return -1
    if (b.id === currentUser?.id) return 1
    return (a.name || a.email).localeCompare(b.name || b.email)
  })

  if (!isOpen && !isClosing) return null

  /*
   * PORTALLED TO document.body, and it has to be (Jon, 2026-08-18: the sheet
   * "appears from wherever the list row is").
   *
   * `position: fixed` is resolved against the nearest ancestor that
   * establishes a containing block, and on mobile this sheet is always inside
   * one: `.task-card` carries `will-change: transform` (styles/components.css)
   * and MainContent's mobile task-area wrapper carries the task-detail
   * parallax `transform`, which it applies even at rest as
   * `translateX(0) scale(1)`. So `fixed inset-x-0 bottom-0` pinned the sheet to
   * the ROW, and the full-screen backdrop covered one card. Measured on a
   * 390x664 viewport: sheet at y=158, backdrop 360x62.
   *
   * No styling escapes a transformed ancestor — the element has to leave the
   * subtree. Same pattern as attachment-viewer and list-settings-popover.
   */
  /*
   * The sheet is a React child of the row that opened it, and that row's
   * onClick opens task details — so every tap inside the sheet did
   * two things (task 465e71e6).
   *
   * PORTALLING DID NOT FIX IT. React propagates events through the REACT tree,
   * not the DOM tree, so a sheet living under <body> still delivers its clicks
   * to the row's handler. The escape has to be explicit.
   *
   * Stopped at the two portal roots rather than on each control: an unhandled
   * gap in the middle of the sheet is invisible until someone taps exactly
   * there. The sheet's own handlers still run — this stops the event LEAVING,
   * it does not stop it arriving.
   */
  const stopLeaking = (event: React.MouseEvent) => event.stopPropagation()

  const sheet = (
    <>
      {/* Backdrop */}
      <div
        className={`fixed inset-0 bg-black z-40 transition-opacity duration-medium ${
          isClosing ? 'opacity-0' : 'opacity-30'
        }`}
        onClick={(event) => {
          // Dismiss, but do not also hand the tap to the row underneath.
          stopLeaking(event)
          handleBackdropClick(event)
        }}
        aria-hidden="true"
      />

      {/* Bottom Sheet */}
      <div
        /*
         * NOT FULL WIDTH (task 8599e136). `inset-x-0` stretched this sheet edge
         * to edge on every screen, which on a desktop window is a very wide
         * strip holding four small controls. It is capped and centred now;
         * `inset-x-0` stays so it still fills a phone, where full width IS the
         * right answer for a bottom sheet.
         *
         * TALLER, because the height was the reason the assignee list was
         * cramped: 50vh had to hold priority, board state, complete/reopen AND
         * a scrolling list of people. 85vh gives the list room; the inner
         * container scrolls rather than the sheet growing past the viewport.
         */
        className={`fixed inset-x-0 bottom-0 z-50 mx-auto w-full max-w-md transform transition-transform duration-medium ease-medium ${
          isClosing ? 'translate-y-full' : 'translate-y-0'
        } max-h-[85vh]`}
        onClick={stopLeaking}
      >
        <div className="flex max-h-[85vh] flex-col overflow-y-auto rounded-t-2xl bg-theme-surface shadow-xl sm:rounded-2xl sm:mb-4">
          {/* Handle */}
          <div className="flex justify-center pt-3 pb-2">
            <div className="w-10 h-1 rounded-full bg-theme-active" />
          </div>

          {/* List row — quick add only, as the first row on iOS (ADEV-930). */}
          {lists && lists.length > 0 && onListSelect && (
            <>
              <div className="px-4 pb-4">
                <label
                  htmlFor="quick-add-list-select"
                  className="text-sm font-medium text-theme-muted mb-3 block"
                >
                  {t('tasks.addToList')}
                </label>
                <select
                  id="quick-add-list-select"
                  value={selectedListId ?? ''}
                  onChange={(event) => onListSelect(event.target.value)}
                  className="w-full h-11 rounded-xl bg-theme-hover px-3 text-base text-theme-primary focus:outline-hidden focus:ring-2 focus:ring-brand"
                >
                  {!lists.some(list => list.id === (selectedListId ?? '')) && (
                    <option value="">{t('tasks.addToList')}</option>
                  )}
                  {lists.map(list => (
                    <option key={list.id} value={list.id}>{list.name}</option>
                  ))}
                </select>
              </div>
              <div className="h-px bg-theme-active" />
              <div className="pt-4" />
            </>
          )}

          {/* Priority Section */}
          <div className="px-4 pb-4">
            <h3 className="text-sm font-medium text-theme-muted mb-3">{t('tasks.priority')}</h3>
            <div className="flex gap-3">
              {PRIORITY_OPTIONS.map((option) => {
                const isSelected = tempPriority === option.value
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => handlePrioritySelect(option.value)}
                    /* A rounded SQUARE, not a stretched bar (task 8599e136).
                       `flex-1` made each option as wide as a quarter of the
                       screen; a priority chip carries one or three characters
                       and reads better as a fixed square. */
                    className={`h-12 w-12 rounded-xl flex items-center justify-center font-medium text-lg transition-all duration-fast active:scale-95 ${
                      isSelected
                        ? `${priorityFillClass(option.value)} text-white`
                        : `bg-transparent border-2 ${priorityOutlineClass(option.value)}`
                    }`}
                    aria-label={t('tasks.priorityLevel', { level: String(option.value) })}
                    aria-pressed={isSelected}
                  >
                    {option.label}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Divider */}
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
              <div className="h-px bg-theme-active" />
            </>
          )}

          {/* Assignee Section */}
          <div className="px-4 py-4">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-medium text-theme-muted">{t('tasks.assignee')}</h3>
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
            <div className="max-h-48 overflow-y-auto -mx-4 px-4 space-y-1">
              {/* Unassigned option */}
              <button
                type="button"
                onClick={() => handleAssigneeSelect(null)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg transition-colors ${
                  tempAssignee === null
                    ? 'bg-theme-selected'
                    : 'hover:bg-theme-hover'
                }`}
              >
                <div className="w-9 h-9 rounded-lg border-2 border-theme-strong flex items-center justify-center">
                  <span className="text-theme-muted text-sm font-medium">{t('tasks.unassignedMark')}</span>
                </div>
                <div className="flex-1 text-left">
                  <div className="text-sm font-medium text-theme-primary">{t('tasks.unassigned')}</div>
                  <div className="text-xs text-theme-muted">{t('tasks.noOneAssigned')}</div>
                </div>
                {tempAssignee === null && (
                  <Check className="w-5 h-5 text-brand shrink-0" />
                )}
              </button>

              {/* User list */}
              {sortedUsers.map((user) => {
                const isSelected = tempAssignee?.id === user.id
                const isCurrentUser = user.id === currentUser?.id
                const isAIAgent = (user as User & { isAIAgent?: boolean }).isAIAgent
                // ADEV-414: an agent with no connection cannot be given tasks.
                if ((user as User & { isConnected?: boolean }).isConnected === false) {
                  return (
                    <div
                      key={user.id}
                      className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg opacity-80"
                    >
                      <Avatar className="w-9 h-9 grayscale">
                        <AvatarImage src={user.image || undefined} alt={user.name || t('tasks.userAvatarAlt')} />
                        <AvatarFallback className="text-xs bg-[rgb(var(--theme-accent))] text-[rgb(var(--theme-accent-text))]">
                          {getInitials(user.name, user.email)}
                        </AvatarFallback>
                      </Avatar>
                      <div className="flex-1 text-left min-w-0">
                        <div className="text-sm font-medium text-theme-muted truncate">
                          {user.name || user.email}
                        </div>
                        <div className="text-xs text-theme-muted truncate">
                          {t('settingsPages.aiAgents.hub.notConnected')}
                        </div>
                      </div>
                      <Link href="/settings/agents-connections" className="text-xs text-brand hover:underline shrink-0">
                        {t('tasks.agentConnectToUse')}
                      </Link>
                    </div>
                  )
                }
                return (
                  <button
                    key={user.id}
                    type="button"
                    onClick={() => handleAssigneeSelect(user)}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg transition-colors ${
                      isSelected
                        ? 'bg-theme-selected'
                        : 'hover:bg-theme-hover'
                    }`}
                  >
                    <Avatar className="w-9 h-9">
                      <AvatarImage src={user.image || undefined} alt={user.name || t('tasks.userAvatarAlt')} />
                      <AvatarFallback className="text-xs bg-[rgb(var(--theme-accent))] text-[rgb(var(--theme-accent-text))]">
                        {getInitials(user.name, user.email)}
                      </AvatarFallback>
                    </Avatar>
                    <div className="flex-1 text-left min-w-0">
                      <div className="text-sm font-medium text-theme-primary truncate">
                        {user.name || user.email}
                      </div>
                      <div className="text-xs text-theme-muted truncate">
                        {isAIAgent ? t('profilePage.aiAgent') : isCurrentUser ? t('tasks.assigneeYou') : user.email}
                      </div>
                    </div>
                    {isSelected && (
                      <Check className="w-5 h-5 text-brand shrink-0" />
                    )}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Bottom safe area for iOS */}
          <div className="h-safe-area-inset-bottom pb-6" />
        </div>
      </div>
    </>
  )

  // No document during SSR; the sheet only ever opens from a tap anyway.
  if (typeof window === 'undefined') return null

  return createPortal(sheet, document.body)
}

export default PriorityAssigneePicker
