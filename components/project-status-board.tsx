"use client"

import { scrollBehavior } from "@/lib/design/reduced-motion"
import { canUserEditTask } from "@/lib/list-permissions"
import { LONG_PRESS_MS, LONG_PRESS_SLOP_PX } from "@/lib/touch-timing"
import React from "react"
import { useHoldBoardColumnOnFocus } from "@/hooks/use-hold-board-column-on-focus"
import { useSurfaceState } from "@/hooks/use-first-load"
import { FirstLoadGate } from "@/components/TaskManager/FirstLoadGate"
import type { CreateTaskOptions } from "@/hooks/task-manager/create-task-options"
import { BoardColumns } from "@/components/board-columns"
import { BoardScroller } from "@/components/board-scroller"
import { boardCells, presentBoardColumns } from "@/lib/board-presentation"
import { sortTasksForList } from "@/lib/task-sort"
import { applyBoardLiveFilters, type BoardLiveFilters } from "@/lib/board-live-filters"
import { useDoneSince } from "@/hooks/use-done-since"
import { useBoardCardActions } from "@/hooks/use-board-card-actions"
import type { Task, TaskList, User } from "@/types/task"
import {
  type ProjectBoardColumn,
  VIRTUAL_INBOX_COLUMN_ID,
  VIRTUAL_DONE_COLUMN_ID,
  getProjectBoardColumns,
  getProjectDomainTasks,
  getProjectIdForBoard,
} from "@/lib/project-status"
import { useProjectCustomStates } from "@/hooks/useProjectCustomStates"
import { useQuickAddListPicker } from "@/hooks/use-quick-add-list-picker"
import { defaultBoardRowListIds } from "@/lib/project-board-rows"
import { useProjectFields } from "@/hooks/use-project-fields"
import { useProjectFieldValues } from "@/hooks/use-project-field-values"
import type { ClickModifiers } from "@/lib/selection"
import {
  githubBoardListFor,
  matchesProjectFieldFilter,
  projectFieldValuesOf,
  resolveProjectFieldFilter,
} from "@/lib/project-field-filter"

interface ProjectStatusBoardProps {
  allTasks: Task[]
  lists: TaskList[]
  /** The list on screen, for when `lists` does not hold it: a public list the viewer has no role on (ADEV-1333). */
  openList?: TaskList | null
  selectedListId: string
  currentUser?: User | null
  onUpdateTask: (task: Task) => void
  onCopyTask?: (taskId: string, targetListId?: string, includeComments?: boolean) => Promise<void>
  onCreateTask: (title: string, options?: CreateTaskOptions) => Promise<string | null>
  isOneColumn?: boolean
  /**
   * Opens task details the way a list row does, at every width (AWTD-1653,
   * core DS30; AITD-679). The card passes itself as the anchor: a phone pushes
   * the full-screen view, a multi-column board floats the callout beside the
   * card (components/board-task-callout.tsx). A card never expands in place.
   */
  onOpenTask?: (taskId: string, anchor?: HTMLElement, modifiers?: ClickModifiers) => void
  /** The task whose details are open, so its card reads as selected like a row. */
  selectedTaskId?: string | null
  /**
   * The Sort & Filters currently set on the list (ADEV-145). Absent, the board
   * falls back to the list's saved sort and no extra filters.
   */
  liveFilters?: BoardLiveFilters & { sortBy?: string }
}

export function ProjectStatusBoard({
  allTasks,
  lists: ownLists,
  openList,
  selectedListId,
  currentUser,
  onUpdateTask,
  onCopyTask,
  onCreateTask,
  isOneColumn = false,
  onOpenTask,
  selectedTaskId = null,
  liveFilters,
}:ProjectStatusBoardProps) {
  // Someone else's list is not among the viewer's own, so the board reads the open list beside them.
  const foreignList = openList?.id === selectedListId && !ownLists.some(list => list.id === selectedListId) ? openList : null
  const lists = React.useMemo(() => (foreignList ? [...ownLists, foreignList] : ownLists), [ownLists, foreignList])
  // Asked of someone else's list only. A synced list does not say who is in its project, so asking
  // it of the viewer's own would refuse a project member whom the server lets move cards.
  const canMove = (task: Task) =>
    !foreignList || Boolean(currentUser && canUserEditTask(currentUser, task, foreignList))

  const projectId = getProjectIdForBoard(lists, selectedListId)
  // Custom columns live on the project (task b346e377). Undefined while the
  // read is in flight, so the three defaults render immediately and the
  // customs join them when it lands.
  const customStates = useProjectCustomStates(projectId, selectedListId)
  const columns = React.useMemo<ProjectBoardColumn[]>(
    () => (projectId ? getProjectBoardColumns(customStates) : []),
    [projectId, customStates],
  )
  const selectedList = lists.find(list => list.id === selectedListId)
  const [doneSince, setDoneSince] = useDoneSince(currentUser?.id, selectedListId)

  // The caller's project-field filter (AWTD-1259). Only a GitHub board has
  // fields, and a stale value resolves to null, so it can never blank a board.
  const githubBoard = githubBoardListFor(lists, projectId)
  const { fields: fieldSchema } = useProjectFields(githubBoard ? projectId : null)
  const fieldFilter = React.useMemo(
    () => resolveProjectFieldFilter(selectedList?.filterProjectField, fieldSchema),
    [selectedList?.filterProjectField, fieldSchema],
  )
  const fieldValues = useProjectFieldValues(fieldFilter && githubBoard ? githubBoard.id : null)

  const scrollRef = React.useRef<HTMLDivElement | null>(null)
  const longPressTimerRef = React.useRef<number | null>(null)
  const touchDragRef = React.useRef<{ taskId: string; columnIndex: number; active: boolean } | null>(null)
  const pressStartRef = React.useRef<{ x: number; y: number } | null>(null)
  // The column a phone's long-press drag would drop on, so it draws as targeted (ADEV-838 B12).
  const [touchTargetIndex, setTouchTargetIndex] = React.useState<number | null>(null)
  const suppressClickTaskIdRef = React.useRef<string | null>(null)

  React.useEffect(() => {
    return () => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current)
      }
    }
  }, [])

  const scopedTasks = React.useMemo(() => {
    if (!projectId) return []
    const projectTasks = getProjectDomainTasks(allTasks, lists, projectId)

    // The board always shows the selected list's tasks (the list is the
    // management entity). Narrow the project's domain tasks to the selected
    // domain list; status lists fall back to the full project set.
    const isDomainListSelected =
      selectedList?.projectId === projectId && selectedList.listType !== "status"
    return isDomainListSelected && selectedList
      ? projectTasks.filter(task => task.lists?.some(l => l.id === selectedList.id))
      : projectTasks
  }, [allTasks, lists, projectId, selectedList])

  const boardTasks = React.useMemo(() => {
    // Completed tasks are not trimmed to the list's recently-completed window:
    // the Done period (ADEV-133) bounds the Done column, so "This week" and
    // "All time" can reach past it. The window bounds the list view only (ADEV-191).
    // The field filter applies once the values are in; until then the board shows unfiltered.
    const trimmed = scopedTasks.filter(task =>
      !fieldValues || matchesProjectFieldFilter(projectFieldValuesOf(task, fieldValues), fieldFilter),
    )

    const sortBy = selectedList?.sortBy || 'auto'
    const manualOrder = Array.isArray((selectedList as TaskList | undefined)?.manualSortOrder)
      ? ((selectedList as TaskList).manualSortOrder as unknown as string[]).filter(
          (id): id is string => typeof id === 'string',
        )
      : undefined

    return sortTasksForList(applyBoardLiveFilters(trimmed, liveFilters, currentUser?.id), liveFilters?.sortBy || sortBy, manualOrder)
  }, [scopedTasks, selectedList, fieldFilter, fieldValues, liveFilters, currentUser?.id])

  const { moveCard, openOptions, overlays } = useBoardCardActions({
    cards: boardTasks, allTasks, lists, columns, currentUser, canMove, onUpdateTask,
  })

  // With no cards and nothing loaded, the columns would each say they are empty (ADEV-1332). Until the
  // list's project is known there are no columns to draw, and it is the account's load that brings it.
  const surface = useSurfaceState({
    listId: projectId ? selectedListId : null,
    lists: ownLists,
    hasTasks: boardTasks.length > 0,
    // Only a filter comes between the two.
    filtered: scopedTasks.length > boardTasks.length,
  })
  const awaitingLoad = surface.state === "loading" || surface.state === "failed"

  // Phone width opens on Inbox, not on Waiting at the leading edge (ADEV-132):
  // Waiting is what you scroll left to. Wide layouts start at the leading edge.
  // Once per board, so a later column change never yanks the carousel back.
  const openedOnInboxRef = React.useRef<string | null>(null)
  const hasColumns = columns.length > 0 && !awaitingLoad
  React.useLayoutEffect(() => {
    if (!isOneColumn || !projectId || !hasColumns) return
    if (openedOnInboxRef.current === projectId) return
    const container = scrollRef.current
    const inbox = container?.querySelector<HTMLElement>('[data-column-kind="inbox"]')
    if (!container || !inbox) return
    openedOnInboxRef.current = projectId
    inbox.scrollIntoView?.({ behavior: "auto", block: "nearest", inline: "start" })
  }, [isOneColumn, projectId, hasColumns])

  useHoldBoardColumnOnFocus(scrollRef, isOneColumn, hasColumns)

  const projectListIds = React.useMemo(
    () => (projectId ? defaultBoardRowListIds(projectId, lists) : []),
    [projectId, lists],
  )
  const defaultListId = selectedList?.projectId === projectId && selectedList.listType !== "status"
    ? selectedList.id
    : projectListIds[0] ?? null
  // The quick-add sheet's List row (ADEV-930): the same rule as the project's flat board.
  const { listId: pickedQuickAddListId, listPicker: projectListPicker } = useQuickAddListPicker({
    projectId,
    lists,
    savedListIds: null,
    rowIds: projectListIds,
    defaultListId,
  })
  // The board shows the selected list's tasks only, so a card added here joins that list: core's
  // answer for the whole project (or a pick of another list) put it where this board never drew
  // it (ADEV-972).
  const boardIsOneList = selectedList?.projectId === projectId && selectedList.listType !== "status"
  const quickAddListId = boardIsOneList && selectedList ? selectedList.id : pickedQuickAddListId
  const listPicker = boardIsOneList ? undefined : projectListPicker

  if (awaitingLoad) {
    return (
      <div className="flex h-full items-center justify-center">
        <FirstLoadGate surface={surface} />
      </div>
    )
  }

  if (!projectId || columns.length === 0) {
    return null
  }

  const scrollToColumn = (index: number) => {
    const nextIndex = Math.max(0, Math.min(columns.length - 1, index))
    const container = scrollRef.current
    const column = container?.querySelector<HTMLElement>(`[data-column-index="${nextIndex}"]`)
    column?.scrollIntoView({ behavior: scrollBehavior(), block: "nearest", inline: "center" })
  }

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = null
    }
  }

  const handlePointerDown = (event: React.PointerEvent<HTMLElement>, taskId: string, columnIndex: number) => {
    if (!isOneColumn || event.pointerType === "mouse") return

    clearLongPress()
    const target = event.currentTarget
    const pointerId = event.pointerId
    touchDragRef.current = { taskId, columnIndex, active: false }
    pressStartRef.current = { x: event.clientX, y: event.clientY }
    longPressTimerRef.current = window.setTimeout(() => {
      touchDragRef.current = { taskId, columnIndex, active: true }
      setTouchTargetIndex(columnIndex)
      suppressClickTaskIdRef.current = taskId
      target.setPointerCapture(pointerId)
    }, LONG_PRESS_MS)
  }

  const handlePointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const drag = touchDragRef.current
    if (!drag) return

    if (!drag.active) {
      // A finger that drifts past the slop is scrolling, not pressing (gesture.long-press-slop).
      const start = pressStartRef.current
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > LONG_PRESS_SLOP_PX) {
        clearLongPress()
        touchDragRef.current = null
      }
      return
    }

    event.preventDefault()
    const edgeSize = 54
    const viewportWidth = window.innerWidth
    if (event.clientX < edgeSize && drag.columnIndex > 0) {
      const nextIndex = drag.columnIndex - 1
      touchDragRef.current = { ...drag, columnIndex: nextIndex }
      setTouchTargetIndex(nextIndex)
      scrollToColumn(nextIndex)
    } else if (event.clientX > viewportWidth - edgeSize && drag.columnIndex < columns.length - 1) {
      const nextIndex = drag.columnIndex + 1
      touchDragRef.current = { ...drag, columnIndex: nextIndex }
      setTouchTargetIndex(nextIndex)
      scrollToColumn(nextIndex)
    }
  }

  const handlePointerEnd = () => {
    clearLongPress()
    const drag = touchDragRef.current
    touchDragRef.current = null
    setTouchTargetIndex(null)
    if (!drag?.active) return

    const targetColumn = columns[drag.columnIndex]
    if (targetColumn) {
      moveCard(drag.taskId, targetColumn)
    }

    window.setTimeout(() => {
      if (suppressClickTaskIdRef.current === drag.taskId) {
        suppressClickTaskIdRef.current = null
      }
    }, 0)
  }

  const visibleIds = boardTasks.map(task => task.id)

  const columnTestId = (column: ProjectBoardColumn) => {
    if (column.id === VIRTUAL_INBOX_COLUMN_ID) return 'status-column-inbox'
    if (column.id === VIRTUAL_DONE_COLUMN_ID) return 'status-column-done'
    // A status column's id IS its role, so this reads `status-column-ready`
    // the way it always has. It used to prefer `statusList.statusRole` — but
    // nothing has assigned `statusList` since the status rows were deleted, so
    // that branch was already unreachable, and AWTD-853 retired the field.
    return `status-column-${column.id}`
  }

  return (
    <div className="flex h-full flex-col" data-surface-state={surface.state}>
      {/* Board status management lives in the list-settings "Statuses" tab. */}
      <BoardScroller scrollRef={scrollRef} isOneColumn={isOneColumn} testId="project-status-board">
        <BoardColumns
          columns={presentBoardColumns(columns, boardCells(boardTasks, columns), doneSince)}
          list={selectedList}
          currentListId={selectedListId}
          lists={lists}
          currentUser={currentUser}
          selectedTaskId={selectedTaskId}
          visibleIds={visibleIds}
          isOneColumn={isOneColumn}
          doneSince={doneSince}
          onDoneSinceChange={setDoneSince}
          columnTestId={columnTestId}
          cardTestId={task => `status-card-${task.id}`}
          quickAddTestId={column => `status-add-${column.id}`}
          quickAddListId={quickAddListId ?? undefined}
          listPicker={listPicker}
          canMove={canMove}
          onDropCard={moveCard}
          onOpenOptions={openOptions}
          onOpenTask={onOpenTask}
          onUpdateTask={onUpdateTask}
          onCopyTask={onCopyTask}
          onCreateTask={onCreateTask}
          touchDrag={{
            targetIndex: touchTargetIndex,
            onPointerDown: handlePointerDown,
            onPointerMove: handlePointerMove,
            onPointerEnd: handlePointerEnd,
            consumeSuppressedClick: (taskId) => {
              if (suppressClickTaskIdRef.current !== taskId) return false
              suppressClickTaskIdRef.current = null
              return true
            },
          }}
        />
      </BoardScroller>

      {overlays}
    </div>
  )
}
