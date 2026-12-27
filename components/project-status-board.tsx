"use client"

import { scrollBehavior } from "@/lib/design/reduced-motion"
import { canUserEditTask } from "@/lib/list-permissions"
import { LONG_PRESS_MS, LONG_PRESS_SLOP_PX } from "@/lib/touch-timing"
import React from "react"
import { useHoldBoardColumnOnFocus } from "@/hooks/use-hold-board-column-on-focus"
import { useFirstLoad } from "@/hooks/use-first-load"
import { foreignListIdFor } from "@/lib/task-list-scope"
import { FirstLoadGate } from "@/components/TaskManager/FirstLoadGate"
import type { CreateTaskOptions } from "@/hooks/task-manager/create-task-options"
import { BoardCard } from "@/components/board-card"
import { BoardColumn } from "@/components/board-column"
import { BoardScroller } from "@/components/board-scroller"
import { sortTasksForList } from "@/lib/task-sort"
import { applyBoardLiveFilters, type BoardLiveFilters } from "@/lib/board-live-filters"
import { sortDoneColumnTasks } from "@/lib/board-done-column"
import { floatAttentionFirst } from "@/lib/task-attention"
import { useDoneSince } from "@/hooks/use-done-since"
import { filterDoneSince } from "@/lib/board-done-since"
import type { Task, TaskList, User } from "@/types/task"
import {
  type ProjectBoardColumn,
  VIRTUAL_INBOX_COLUMN_ID,
  VIRTUAL_DONE_COLUMN_ID,
  getProjectBoardColumns,
  getProjectDomainTasks,
  getProjectIdForBoard,
  getTaskProjectColumnId,
  resolveProjectColumnMove,
} from "@/lib/project-status"
import { TaskOptionsSheet } from "@/components/task-options-sheet"
import { taskOptionsSheetOpens } from "@/lib/task-options-sheet"
import { useCompletionConfirmation } from "@/components/completion-confirmation"
import { useProjectCustomStates } from "@/hooks/useProjectCustomStates"
import { useQuickAddListPicker } from "@/hooks/use-quick-add-list-picker"
import { defaultBoardRowListIds } from "@/lib/project-board-rows"
import { useProjectFields } from "@/hooks/use-project-fields"
import { useProjectFieldValues } from "@/hooks/use-project-field-values"
import type { ClickModifiers } from "@/lib/selection"
import { useCarriedColumnMove } from "@/hooks/task-manager/useCarriedColumnMove"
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
  // A task's own copy of its list does not say the list is public. A read-only card is given the
  // open list instead, so it draws the public Copy button where its status control would be.
  const cardTask = (task: Task): Task =>
    canMove(task) ? task : { ...task, lists: task.lists?.map(list => (list.id === foreignList?.id ? foreignList : list)) }
  const [optionsTaskId, setOptionsTaskId] = React.useState<string | null>(null)
  const completion = useCompletionConfirmation(currentUser?.id)
  const carriedMove = useCarriedColumnMove({ tasks: allTasks, lists, currentUser })

  const projectId = getProjectIdForBoard(lists, selectedListId)
  // Custom columns live on the project (task b346e377). Undefined while the
  // read is in flight, so the three defaults render immediately and the
  // customs join them when it lands.
  const customStates = useProjectCustomStates(projectId)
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

  const boardTasks = React.useMemo(() => {
    if (!projectId) return []
    const projectTasks = getProjectDomainTasks(allTasks, lists, projectId)

    // The board always shows the selected list's tasks (the list is the
    // management entity). Narrow the project's domain tasks to the selected
    // domain list; status lists fall back to the full project set.
    const isDomainListSelected =
      selectedList?.projectId === projectId && selectedList.listType !== "status"
    const scoped = isDomainListSelected && selectedList
      ? projectTasks.filter(task => task.lists?.some(l => l.id === selectedList.id))
      : projectTasks

    // Completed tasks are not trimmed to the list's recently-completed window:
    // the Done period (ADEV-133) bounds the Done column, so "This week" and
    // "All time" can reach past it. The window bounds the list view only (ADEV-191).
    // The field filter applies once the values are in; until then the board shows unfiltered.
    const trimmed = scoped.filter(task =>
      !fieldValues || matchesProjectFieldFilter(projectFieldValuesOf(task, fieldValues), fieldFilter),
    )

    const sortBy = selectedList?.sortBy || 'auto'
    const manualOrder = Array.isArray((selectedList as TaskList | undefined)?.manualSortOrder)
      ? ((selectedList as TaskList).manualSortOrder as unknown as string[]).filter(
          (id): id is string => typeof id === 'string',
        )
      : undefined

    return sortTasksForList(applyBoardLiveFilters(trimmed, liveFilters), liveFilters?.sortBy || sortBy, manualOrder)
  }, [allTasks, lists, projectId, selectedList, fieldFilter, fieldValues, liveFilters])

  // With no cards and nothing loaded, the columns would each say they are empty (ADEV-1332). Once the
  // account has loaded, a list that is not one of the viewer's own answers by its own read (ADEV-1330).
  const accountLoaded = useFirstLoad().phase === "ready"
  const ownReadId = accountLoaded ? foreignListIdFor(selectedListId, ownLists) : null
  const awaitingLoad = useFirstLoad(ownReadId).phase !== "ready" && boardTasks.length === 0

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
      <div className="flex h-full items-center justify-center px-4">
        <FirstLoadGate listId={ownReadId} />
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

  const moveTaskToColumn = (taskId: string, column: ProjectBoardColumn, { fromSheet = false } = {}) => {
    const task = boardTasks.find(candidate => candidate.id === taskId)
    if (!task || !canMove(task)) return
    // The sheet is the confirmation and acts on the one task it shows, never on the
    // rest of a selection (ADEV-977).
    if (fromSheet) {
      applyMove(task, column)
      return
    }
    // Dragging one of several selected cards carries the rest (ADEV-705).
    if (carriedMove(taskId, column, picked => applyMove(picked, column))) return
    // A drop or a touch drag onto Done asks when the task is someone else's
    // (ADEV-71). Nothing moves until the answer: a cancelled drop leaves the
    // card in its column.
    completion.requestColumnMove(task, column, () => applyMove(task, column))
  }

  const applyMove = (task: Task, column: ProjectBoardColumn) => {
    const result = resolveProjectColumnMove(task, column, lists)
    const listById = new Map(lists.map(list => [list.id, list]))
    const nextLists = result.listIds
      .map(listId => listById.get(listId))
      .filter((list): list is TaskList => Boolean(list))

    onUpdateTask({
      ...task,
      completed: result.completed,
      lists: nextLists,
      // Status is a state on the task (AWTD-562). Written alongside the list
      // membership so web is authoritative while iOS still reads the list.
      statusRole: result.statusRole,
    } as typeof task)
  }

  const handleDrop = (event: React.DragEvent<HTMLDivElement>, column: ProjectBoardColumn) => {
    event.preventDefault()
    const taskId = event.dataTransfer.getData("text/plain")
    moveTaskToColumn(taskId, column)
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
      moveTaskToColumn(drag.taskId, targetColumn)
    }

    window.setTimeout(() => {
      if (suppressClickTaskIdRef.current === drag.taskId) {
        suppressClickTaskIdRef.current = null
      }
    }, 0)
  }

  // A card opens task details exactly as a list row does — the same handler,
  // the same detail view — and never expands in place (core DS30, AWTD-1653,
  // AITD-679). Where the details appear is the layout's call, not the board's.
  const activateCard = (taskId: string, card: HTMLElement, modifiers?: ClickModifiers) => {
    onOpenTask?.(taskId, card, modifiers)
  }
  // Shift+click reaches within a column; Cmd/Ctrl+click may add a card from any (ADEV-705).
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
    <div className="flex h-full flex-col">
      {/* Board status management lives in the list-settings "Statuses" tab. */}
      <BoardScroller scrollRef={scrollRef} isOneColumn={isOneColumn} testId="project-status-board">
        {columns.map((column, columnIndex) => {
          const isDoneColumn = column.kind === 'done'
          const inColumn = boardTasks.filter(task =>
            getTaskProjectColumnId(task, columns) === column.id
          )
          // Done is newest-completed first whatever the list's sort — the
          // same on every client (lib/board-done-column.ts).
          // The period filters the cards as well as the count (ADEV-133).
          // Inbox cards the server escalated come first, whatever the list's sort (lib/task-attention.ts).
          const tasksForColumn = isDoneColumn
            ? sortDoneColumnTasks(filterDoneSince(inColumn, doneSince))
            : column.kind === 'inbox' || column.id === 'ready' ? floatAttentionFirst(inColumn) : inColumn

          const columnIds = tasksForColumn.map(task => task.id)

          return (
            <BoardColumn
              key={column.id}
              column={column}
              columnIndex={columnIndex}
              testId={columnTestId(column)}
              isOneColumn={isOneColumn}
              tasks={tasksForColumn}
              list={selectedList}
              doneSince={doneSince}
              onDoneSinceChange={setDoneSince}
              onDrop={(event) => handleDrop(event, column)}
              isTouchDragTarget={touchTargetIndex === columnIndex}
              quickAdd={{
                listId: quickAddListId ?? undefined,
                listPicker,
                lists,
                currentUser,
                onCreateTask,
                testId: `status-add-${column.id}`,
              }}
              renderCard={(task) => (
                <BoardCard
                  task={cardTask(task)}
                  lists={lists}
                  testId={`status-card-${task.id}`}
                  currentUserId={currentUser?.id}
                  currentListId={selectedListId}
                  isSelected={selectedTaskId === task.id}
                  isMobile={isOneColumn}
                  isDone={isDoneColumn}
                  canMove={canMove(task)}
                  onActivate={activateCard}
                  selectionScope={{ columnIds, visibleIds }}
                  onToggleComplete={() => onUpdateTask({ ...task, completed: !task.completed })}
                  onCopyPublic={async () => {
                    if (onCopyTask) await onCopyTask(task.id)
                  }}
                  onPointerDown={(event) => handlePointerDown(event, task.id, columnIndex)}
                  onPointerMove={handlePointerMove}
                  onPointerEnd={handlePointerEnd}
                  consumeSuppressedClick={(taskId) => {
                    if (suppressClickTaskIdRef.current !== taskId) return false
                    suppressClickTaskIdRef.current = null
                    return true
                  }}
                  /* Every card opens the sheet, as on iOS (ADEV-977). */
                  onOpenOptions={
                    taskOptionsSheetOpens({ task, currentUserId: currentUser?.id, surface: 'boardCard' })
                      ? () => setOptionsTaskId(task.id)
                      : undefined
                  }
                />
              )}
            />
          )
        })}
      </BoardScroller>

      {/* The leading control on a card opens this instead of completing the
          task (AWTD-877, ADEV-977; the project layout that also opened
          it, task ffa5bbb5, left web in ADEV-56).

          THE BOARD PASSES ITS OWN COLUMNS, which is the whole reason this is
          wired separately from the list rows. getProjectBoardColumns carries
          the project's CUSTOM states and the list ids that back the defaults —
          "custom states if relevant", in Jon's words. A list row has no project
          and gets the plain trio; here they finally appear.

          Selection routes through moveTaskToColumn, the same function
          drag-and-drop uses, so a state set from the sheet and a card dragged
          into a column cannot disagree about what the move means. */}
      {optionsTaskId && (() => {
        const task = boardTasks.find(candidate => candidate.id === optionsTaskId)
        if (!task) return null
        return (
          <TaskOptionsSheet
            task={task}
            isOpen
            onClose={() => setOptionsTaskId(null)}
            currentUser={currentUser ?? undefined}
            boardColumns={columns}
            onUpdateTask={onUpdateTask}
            onMoveToColumn={columnId => {
              const column = columns.find(candidate => candidate.id === columnId)
              if (column) moveTaskToColumn(task.id, column, { fromSheet: true })
            }}
            onToggleComplete={() => onUpdateTask({ ...task, completed: !task.completed })}
          />
        )
      })()}
      {completion.dialog}
    </div>
  )
}
