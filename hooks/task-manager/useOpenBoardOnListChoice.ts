import * as React from 'react'
import { useCoarsePointer } from '@/hooks/use-coarse-pointer'
import { useMessagesLink } from '@/hooks/messages-link-context'
import { shouldOpenBoardOnListChoice } from '@/lib/board-mode-transition'
import { listPath } from '@/lib/task-list-scope'

interface Options {
  selectedListId: string
  selectedTaskId: string
  hasProjectBoard: boolean
  isWideLayout: boolean
  taskViewMode: 'list' | 'board'
  setTaskViewMode: (mode: 'list' | 'board') => void
  /** What a link to a list's messages needs put away or switched to. */
  messages: {
    setSelectedListId: (listId: string) => void
    closeTaskDetail: () => void
    handleMobileBack: () => void
    setShowMobileSidebar: (open: boolean) => void
    setActivePanel: (panel: 'tasks' | 'chat') => void
  }
}

/**
 * ADEV-1203: phone and tablet open a project's list on its board each time a list is chosen, a
 * tablet on its side included (ADEV-1240; the rule is core's, lib/board-mode-transition.ts).
 * `pending` stays set until the board exists (hasProjectBoard can arrive after the list).
 * A link to the list's messages opens those instead (ADEV-1701).
 */
export function useOpenBoardOnListChoice({
  selectedListId,
  selectedTaskId,
  hasProjectBoard,
  isWideLayout,
  taskViewMode,
  setTaskViewMode,
  messages,
}: Options) {
  const touch = useCoarsePointer()
  // A list without a board always shows rows.
  React.useEffect(() => {
    if (!hasProjectBoard && taskViewMode === 'board') setTaskViewMode('list')
  }, [hasProjectBoard, taskViewMode, setTaskViewMode])

  const pendingRef = React.useRef(true)
  const chosenListRef = React.useRef(selectedListId)
  if (chosenListRef.current !== selectedListId) {
    chosenListRef.current = selectedListId
    pendingRef.current = true
  }

  const linkedListId = useMessagesLink()
  const followedRef = React.useRef<string | null>(null)
  // Before the board's effect, so the board never opens over the messages.
  React.useEffect(() => {
    if (!linkedListId) followedRef.current = null
    if (!linkedListId || followedRef.current === linkedListId) return
    // Also puts away settings or a project's board, which can be open over the same list.
    messages.setSelectedListId(linkedListId)
    if (selectedListId !== linkedListId) return
    followedRef.current = linkedListId
    pendingRef.current = false
    setTaskViewMode('list')
    messages.closeTaskDetail()
    messages.handleMobileBack()
    messages.setShowMobileSidebar(false)
    messages.setActivePanel('chat')
    // Followed once: a reload, or going back to the tasks, does not open them again.
    window.history.replaceState(null, '', listPath(linkedListId))
  }, [linkedListId, selectedListId, messages, setTaskViewMode])

  React.useEffect(() => {
    if (selectedTaskId) pendingRef.current = false
    if (!shouldOpenBoardOnListChoice({
      pending: pendingRef.current,
      hasBoard: hasProjectBoard,
      wide: isWideLayout,
      touch,
      namesTask: Boolean(selectedTaskId),
    })) return
    pendingRef.current = false
    setTaskViewMode('board')
  }, [selectedListId, hasProjectBoard, isWideLayout, touch, selectedTaskId, setTaskViewMode])
}
