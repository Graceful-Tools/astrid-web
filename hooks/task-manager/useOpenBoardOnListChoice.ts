import * as React from 'react'
import { shouldOpenBoardOnListChoice } from '@/lib/board-mode-transition'

interface Options {
  selectedListId: string
  selectedTaskId: string
  hasProjectBoard: boolean
  isWideLayout: boolean
  taskViewMode: 'list' | 'board'
  setTaskViewMode: (mode: 'list' | 'board') => void
}

/**
 * ADEV-1203: phone and tablet open a project's list on its board each time a list is chosen.
 * `pending` stays set until the board exists (hasProjectBoard can arrive after the list).
 */
export function useOpenBoardOnListChoice({
  selectedListId,
  selectedTaskId,
  hasProjectBoard,
  isWideLayout,
  taskViewMode,
  setTaskViewMode,
}: Options) {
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
  React.useEffect(() => {
    if (selectedTaskId) pendingRef.current = false
    if (!shouldOpenBoardOnListChoice({
      pending: pendingRef.current,
      hasProjectBoard,
      isWideLayout,
      hasSelectedTask: Boolean(selectedTaskId),
    })) return
    pendingRef.current = false
    setTaskViewMode('board')
  }, [selectedListId, hasProjectBoard, isWideLayout, selectedTaskId, setTaskViewMode])
}
