"use client"

import React from "react"
import { TaskRowContent } from "../../task-row-content"
import { LazyRowSwipeLayer, LazyTaskOptionsSheet as TaskOptionsSheet } from "@/components/TaskManager/lazy-panels"
import { taskOptionsSheetOpens } from "@/lib/task-options-sheet"
import { useCompletionConfirmation } from "@/components/completion-confirmation"
import type { TaskDragCapability } from "@/lib/touch-drag-sort"
import { canUserEditTask } from "@/lib/list-permissions"
import { askRowSwipe } from "@/lib/row-swipe"
import { boardColumnsFor, resolveColumnMove } from "@/lib/task-status"
import {
  type BoardRowContext,
  resolveProjectColumnMove,
} from "@/lib/project-status"
import { taskBoardStatus, type BoardStatusSource } from "@/lib/task-board-status"
import type { Task, TaskList } from "@/types/task"
import { subtaskIndent } from "@/lib/design/subtask-indent"
import type { TaskManagerControllerReturn } from "@/hooks/task-manager/controller-contract"
import { useIsBulkSelected } from "@/hooks/task-manager/bulk-selection-context"

interface DraggingTaskMetrics {
  taskId: string
  height: number
}

/**
 * The slice of the task-manager controller that a single row needs:
 * selection + drag state plus the per-task action handlers. Bundling these
 * behind the shared contract (Stage 20b) replaces ~14 drilled props with one,
 * and lets TypeScript catch any handler the controller drops.
 */
export type TaskRowControllerSlice = Pick<
  TaskManagerControllerReturn,
  | 'selectedTaskId'
  | 'activeDragTaskId'
  | 'dragTargetTaskId'
  | 'dragTargetPosition'
  | 'manualSortActive'
  | 'manualSortPreviewActive'
  | 'effectiveSession'
  | 'handleTaskClick'
  | 'handleToggleTaskComplete'
  | 'handleCopyTask'
  | 'handleTaskDragStart'
  | 'handleTaskDragHover'
  | 'handleTaskDragLeaveTask'
  | 'handleTaskDragEnd'
  | 'handleUpdateTask'
> & {
  /** What a full swipe on the row performs. Absent, the row has no swipe (ADEV-1089). */
  handleDeleteTask?: (taskId: string) => void | Promise<void>
}

export interface TaskRowProps {
  task: Task
  /** Indent under the parent row (subtask display mode "indented"). */
  isSubtask?: boolean
  controller: TaskRowControllerSlice
  isMobile: boolean
  isTouchManualSort: boolean
  /**
   * Which drag mechanisms this device can drive (lib/touch-drag-sort.ts).
   *
   * Separate from `isTouchManualSort` because a tablet needs BOTH: the grabber
   * for a finger, `draggable` for a trackpad. `isTouchManualSort` stays the
   * phone-only flag that turns HTML5 drag off.
   */
  dragCapability: TaskDragCapability
  draggingTaskMetrics: DraggingTaskMetrics | null

  // Per-row DOM registration + measurement cache (shared across the list)
  registerTaskRow: (taskId: string) => (node: HTMLDivElement | null) => void
  taskMeasurementsRef: React.MutableRefObject<Map<string, number>>

  // Shared drop-placeholder renderer
  renderManualPlaceholderRow: (
    key: string,
    label?: string,
    options?: { className?: string; style?: React.CSSProperties }
  ) => React.ReactNode

  // Row-local drag infrastructure owned by MainContent (not the controller)
  setDraggingTaskMetrics: (metrics: DraggingTaskMetrics | null) => void
  startMobileDrag: (taskId: string, touchIdentifier: number) => void

  /**
   * The project board this list belongs to, from `getBoardRowContext` — null
   * on a list with no board, which is most of them (task 036ef139).
   *
   * Present, and tapping the leading control opens the options sheet with the
   * BOARD's columns rather than completing the task.
   */
  board?: BoardRowContext | null

  /** The list being viewed; the row does not repeat its chip (AWTD-1025). */
  currentListId?: string | null

  /**
   * What the board-status pill reads (AWTD-1582), from `useBoardRowContext`:
   * the synced lists, the reader's projects and the board being viewed. One
   * object for the whole list. Absent, the row draws no pill.
   */
  boardStatusSource?: BoardStatusSource | null
}

/**
 * A single task row in MainContent's list view: the card wrapper plus its
 * drag/drop handlers, the manual-sort drop overlays, the desktop drag tooltip,
 * the TaskRowContent body, and the mobile manual-sort grab handle.
 *
 * Extracted verbatim from MainContent.tsx (Stage 20a). All per-row layout
 * derivation lives here; behavior is unchanged. Stage 20b bundles these props
 * behind a controller contract.
 */
function TaskRowImpl({
  task,
  controller,
  isMobile,
  isTouchManualSort,
  dragCapability,
  draggingTaskMetrics,
  registerTaskRow,
  taskMeasurementsRef,
  renderManualPlaceholderRow,
  setDraggingTaskMetrics,
  startMobileDrag,
  isSubtask,
  board,
  currentListId,
  boardStatusSource,
}: TaskRowProps) {
  const {
    selectedTaskId,
    activeDragTaskId,
    dragTargetTaskId,
    dragTargetPosition,
    manualSortActive,
    manualSortPreviewActive,
    effectiveSession,
    handleTaskClick: onTaskClick,
    handleToggleTaskComplete: onToggleComplete,
    handleCopyTask: onCopyPublic,
    handleTaskDragStart: onDragStart,
    handleTaskDragHover: onDragHover,
    handleTaskDragLeaveTask: onDragLeaveTask,
    handleTaskDragEnd: onDragEnd,
    handleUpdateTask,
    handleDeleteTask,
  } = controller
  const currentUserId = effectiveSession?.user?.id
  const isDragging = activeDragTaskId === task.id

  // The row's one swipe is core's `rowSwipe` answer (ADEV-1089): a trailing Delete where the viewer
  // may edit the task. The touch layouts only (`isMobile`); a desktop pointer has no touch to start it.
  const swipeList = task.lists?.[0]
  const viewer = effectiveSession?.user
  const canEditRow = swipeList ? (viewer ? canUserEditTask(viewer, task, swipeList) : false) : true
  // The app shell holds its skeleton until the door has loaded (lib/core-rules/browser.ts), so by
  // the time a row renders the answer is there and need not be asked again on every render.
  const swipeActions = React.useMemo(
    () => {
      const offered = isMobile && handleDeleteTask ? askRowSwipe({ id: task.id, canEdit: canEditRow }, 'list') : null
      return offered?.trailing.length ? offered : null
    },
    [isMobile, handleDeleteTask, task.id, canEditRow],
  )
  const performSwipe = React.useCallback(() => {
    void handleDeleteTask?.(task.id)
  }, [handleDeleteTask, task.id])

  // A row on a BOARD opens this sheet rather than completing the task (task
  // 036ef139), and so does SOMEONE ELSE'S task (AWTD-877) — on a plain list row
  // their avatar was inert, which was safe but also withheld reassign,
  // reprioritise and move-column. The "project" display mode used to open it
  // too (task ffa5bbb5); web removed that layout in ADEV-56.
  //
  // The gate is `taskOptionsSheetOpens`, the one every surface asks (ADEV-947).
  // It has to agree with `leadingControlOpensOptions`, because the control
  // only opens what this renders: a mismatch is a dead avatar, not a fallback.
  //
  // The MARK is part of the gate since AWTD-919: a tap completes a checkbox and
  // nothing else, so an unassigned task's "U" opens the sheet on a plain list
  // row like everyone else's avatar already did.
  const [optionsOpen, setOptionsOpen] = React.useState(false)
  const opensOptions = taskOptionsSheetOpens({
    task,
    currentUserId,
    surface: board ? 'boardRow' : 'listRow',
  })

  // Columns from the module, never a local list — status is a state on the
  // task with per-project custom states (AWTD-562). `null` off a board, so the
  // row gets inbox + the user's states + done; ON a board the columns come from
  // the board itself, which is the only place its CUSTOM states exist.
  const genericColumns = React.useMemo(() => boardColumnsFor(null), [])

  // Choosing Done completes the task, so a task that is not yours asks first
  // (ADEV-71) — held until the answer, never moved and moved back.
  const completion = useCompletionConfirmation(currentUserId)
  const { requestColumnMove } = completion
  const applyColumn = React.useCallback(
    (columnId: string) => {
      setOptionsOpen(false)

      if (board) {
        const column = board.columns.find(candidate => candidate.id === columnId)
        if (!column) return
        // The board's own move function, so a state set from the row and a
        // card dragged into a column cannot mean different things — including
        // the stale status membership it strips.
        requestColumnMove(task, column, () => {
          const move = resolveProjectColumnMove(task, column, board.lists)
          const listById = new Map(board.lists.map(entry => [entry.id, entry]))
          const nextLists = move.listIds
            .map(listId => listById.get(listId))
            .filter((entry): entry is TaskList => Boolean(entry))
          handleUpdateTask({
            ...task,
            completed: move.completed,
            lists: nextLists,
            statusRole: move.statusRole,
          } as Task)
        })
        return
      }

      requestColumnMove(task, genericColumns.find(candidate => candidate.id === columnId), () => {
        const move = resolveColumnMove(task, columnId)
        handleUpdateTask({ ...task, statusRole: move.statusRole, completed: move.completed })
      })
    },
    [task, handleUpdateTask, board, genericColumns, requestColumnMove],
  )
  // The board column as a coloured pill — this is a LIST row (AWTD-1582).
  const boardStatus = React.useMemo(
    () => (boardStatusSource ? taskBoardStatus(task, boardStatusSource) : null),
    [task, boardStatusSource],
  )

  // One of several selected (ADEV-705) wears the same selected style as the single selection.
  const inBulkSelection = useIsBulkSelected(task.id)
  const isSelected = selectedTaskId === task.id || inBulkSelection

  // Unified card styling for both mobile and desktop
  const classNames = [
    'task-row task-card transition-theme relative theme-surface theme-border',
    // A completed row keeps its fill; only its title is struck and muted
    // (ADEV-835, audit L7, register DS18).
    task.completed ? 'task-row-completed' : '',
    isSelected
      ? 'task-row-selected theme-bg-selected'
      : 'theme-surface-hover'
  ]
  if (isMobile) {
    classNames.push('mobile-task-item')
    if (!isTouchManualSort) {
      classNames.push('cursor-grab')
    }
  } else {
    classNames.push('cursor-grab')
  }

  if (isDragging) {
    classNames.push('opacity-60 ring-2 ring-brand/40')
  }

  // The row measures itself on commit, but everything derived from that height
  // — the manual-sort grab handle, the drop overlay, the origin placeholder —
  // is computed during RENDER. Before this component was memoised it got the
  // measurement on whatever parent re-render happened next, which was never
  // long in coming. Memoised, that follow-up render does not happen, so a row
  // mounting under mobile manual sort rendered a grabber with no height at all.
  // Recording it in state as well as in the shared map is what schedules the
  // one re-render that reads it back. (Task ed1d85ba.)
  const [selfMeasuredHeight, setSelfMeasuredHeight] = React.useState<number | null>(null)
  // A STABLE ref. It was an inline function that also set state, and an inline ref is a new
  // function every render — so React called it again after every commit, and a row whose
  // height had not settled (the detail pane opening on tap) set state from each commit until
  // React threw #185, "Maximum update depth exceeded" (production, 2026-10-04). The ref now
  // only records the node; measuring happens in the layout effects below.
  const rowNodeRef = React.useRef<HTMLDivElement | null>(null)
  const rowRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      rowNodeRef.current = node
      registerTaskRow(task.id)(node)
    },
    [registerTaskRow, task.id],
  )
  // Keep the shared measurement map current on every commit, as the inline ref used to. It
  // writes a ref, never state, so it cannot schedule another render.
  React.useLayoutEffect(() => {
    if (rowNodeRef.current) registerTaskRow(task.id)(rowNodeRef.current)
  })
  // Only manual sort needs the height on the very first render. The drop overlay and origin
  // placeholder are sized from it too, but they exist only mid-drag, where
  // `draggingTaskMetrics` is already re-rendering the row. Recording it unconditionally would
  // cost every row a second render on mount to learn something nothing was about to draw.
  // Runs when manual sort switches on or the row changes task — not on its own update.
  React.useLayoutEffect(() => {
    const node = rowNodeRef.current
    if (!node || !manualSortActive) return
    const { height } = node.getBoundingClientRect()
    if (height <= 0) return
    setSelfMeasuredHeight(previous => (previous === height ? previous : height))
  }, [manualSortActive, task.id])
  const measuredHeight = taskMeasurementsRef.current.get(task.id) ?? selfMeasuredHeight
  const dropGap = isTouchManualSort ? 0 : 8
  const dropOverlayPosition =
    manualSortPreviewActive && dragTargetTaskId === task.id ? dragTargetPosition : null
  const movingTaskHeight =
    typeof draggingTaskMetrics?.height === 'number'
      ? draggingTaskMetrics.height
      : activeDragTaskId
        ? taskMeasurementsRef.current.get(activeDragTaskId) ?? undefined
        : undefined

  const overlayHeight =
    typeof movingTaskHeight === 'number'
      ? movingTaskHeight
      : measuredHeight ?? undefined

  const overlayTopOffset =
    dropOverlayPosition === 'above'
      ? overlayHeight !== undefined
        ? -(overlayHeight + dropGap)
        : undefined
      : dropOverlayPosition === 'below'
        ? (measuredHeight ?? overlayHeight) !== undefined
          ? (measuredHeight ?? overlayHeight)! + dropGap
          : undefined
        : undefined

  const dropOverlayStyle: React.CSSProperties = {}
  if (overlayHeight !== undefined) {
    dropOverlayStyle.height = `${overlayHeight}px`
  }
  if (overlayTopOffset !== undefined) {
    dropOverlayStyle.top = `${overlayTopOffset}px`
  }

  const shouldRenderDropOverlay =
    dropOverlayPosition === 'above' || dropOverlayPosition === 'below'

  const originPlaceholderStyle: React.CSSProperties = {}
  const originHeight =
    typeof draggingTaskMetrics?.height === 'number' && draggingTaskMetrics.taskId === task.id
      ? draggingTaskMetrics.height
      : measuredHeight ?? undefined
  if (originHeight !== undefined) {
    originPlaceholderStyle.height = `${originHeight}px`
  }

  const rowHeight =
    measuredHeight ??
    (draggingTaskMetrics?.taskId === task.id ? draggingTaskMetrics.height : undefined)
  const mobileGrabberStyle: React.CSSProperties = {
    width: "20%"
  }
  if (rowHeight !== undefined) {
    mobileGrabberStyle.height = `${Math.max(rowHeight / 2, 24)}px`
  }

  return (
    <div key={task.id} className="relative">
      {shouldRenderDropOverlay &&
        renderManualPlaceholderRow(`${task.id}-drop-overlay`, undefined, {
          className: "absolute left-0 right-0 z-20",
          style: dropOverlayStyle
        })}
      {manualSortPreviewActive && isDragging &&
        renderManualPlaceholderRow(`${task.id}-origin-placeholder`, undefined, {
          className: "absolute left-0 right-0 top-0 z-10",
          style: originPlaceholderStyle
        })}
      <div
        ref={rowRef}
        data-task-id={task.id}
        className={classNames.join(' ')}
        onClick={(e) => onTaskClick(task.id, e.currentTarget as HTMLElement, e)}
        draggable={dragCapability.html5Drag}
        onDragStart={(event) => {
          if (!dragCapability.html5Drag) return
          const rect = event.currentTarget.getBoundingClientRect()
          setDraggingTaskMetrics({ taskId: task.id, height: rect.height })
          taskMeasurementsRef.current.set(task.id, rect.height)
          onDragStart(task.id)
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData('text/plain', task.id)
          }
        }}
        onDragOver={(event) => {
          if (!manualSortPreviewActive || !activeDragTaskId || activeDragTaskId === task.id) {
            return
          }
          event.preventDefault()
          const rect = event.currentTarget.getBoundingClientRect()
          const offsetY = event.clientY - rect.top
          const ratio = rect.height > 0 ? offsetY / rect.height : 0
          let position: 'above' | 'below' | null = null
          if (ratio <= 0.35) {
            position = 'above'
          } else if (ratio >= 0.65) {
            position = 'below'
          }
          if (!position) {
            return
          }
          onDragHover(task.id, position)
        }}
        onDragLeave={(event) => {
          if (!manualSortPreviewActive) return
          const related = event.relatedTarget as HTMLElement | null
          if (related && event.currentTarget.contains(related)) {
            return
          }
          onDragLeaveTask(task.id)
        }}
        onDrop={(event) => {
          if (manualSortPreviewActive) {
            event.preventDefault()
          }
        }}
        onDragEnd={() => {
          onDragEnd()
          setDraggingTaskMetrics(null)
        }}
        style={{
          // Per-level subtask indent, the layout.subtask-indent token (16), capped
          // at 4 levels; deeper still shows (register DS12, AWTD-1617).
          ...(task.subtaskDepth ? { marginLeft: subtaskIndent(task.subtaskDepth) } : {}),
          ...(manualSortPreviewActive && isDragging ? { opacity: 0 } : {}),
        }}
      >
        {manualSortPreviewActive && dragTargetTaskId === task.id && !isTouchManualSort && (
          /* A hint that floats over the rows: dark in every theme by design; `dark` makes its tokens answer as Dark (the selected blue). */
          <div className="pointer-events-none absolute -top-12 left-1/2 z-1600 flex w-max -translate-x-1/2 items-center gap-2 rounded-full dark border border-theme-focus/60 bg-theme-selected/95 px-3 py-1.5 text-xs font-medium text-theme-primary shadow-2xl backdrop-blur-sm">
            <span className="inline-flex h-2 w-2 rounded-full bg-success" />
            <span>Drag to move • Hold Shift to add without removing</span>
          </div>
        )}
        {swipeActions && <LazyRowSwipeLayer actions={swipeActions} onPerform={performSwipe} />}
        <TaskRowContent
          task={task}
          currentUserId={currentUserId}
          isSelected={isSelected}
          isMobile={isMobile}
          onToggleComplete={() => onToggleComplete(task.id)}
          onCopyPublic={() => onCopyPublic(task.id)}
          onOpenOptions={opensOptions ? () => setOptionsOpen(true) : undefined}
          onBoard={Boolean(board)}
          currentListId={currentListId}
          boardStatus={boardStatus}
        />
        {opensOptions && (
          <TaskOptionsSheet
            task={task}
            isOpen={optionsOpen}
            onClose={() => setOptionsOpen(false)}
            currentUserId={currentUserId}
            boardColumns={board?.columns}
            onUpdateTask={handleUpdateTask}
            onMoveToColumn={applyColumn}
            onToggleComplete={() => onToggleComplete(task.id)}
          />
        )}
        {completion.dialog}
        {dragCapability.touchDrag && manualSortActive && (
          <div
            className="absolute bottom-0.5 left-1/2 z-30 flex -translate-x-1/2 items-end justify-center"
            style={mobileGrabberStyle}
            onTouchStart={(event) => {
              const touch = event.touches[0]
              if (!touch || !manualSortActive) {
                return
              }
              const rowNode = event.currentTarget.closest("[data-task-id]") as HTMLDivElement | null
              const rect = rowNode?.getBoundingClientRect()
              const height =
                rect?.height ??
                taskMeasurementsRef.current.get(task.id) ??
                draggingTaskMetrics?.height ??
                undefined
              if (height) {
                setDraggingTaskMetrics({ taskId: task.id, height })
                taskMeasurementsRef.current.set(task.id, height)
              }
              startMobileDrag(task.id, touch.identifier)
              onDragStart(task.id)
              event.stopPropagation()
              event.preventDefault()
            }}
          >
            <div className="mb-0.5 h-0.5 w-10 rounded-full bg-muted-foreground/70" />
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * Memoised because a keystroke three components up used to reach every row.
 *
 * `quickTaskInput` lives in useTaskManagerModals, above TaskManagerView and
 * MainContent, so every character typed into the add-task box re-rendered the
 * whole list — 150 rows at the virtualization threshold, and unbounded in
 * manual-sort mode where virtualization is off by design. The default shallow
 * prop comparison is enough now that MainContent hands rows a memoised
 * controller bundle (hooks/task-manager/useTaskRowController.ts) and stable
 * callbacks rather than fresh literals. (Task ed1d85ba.)
 */
export const TaskRow = React.memo(TaskRowImpl)
TaskRow.displayName = 'TaskRow'
