"use client"

/**
 * One column on a board, for the list board and the project board alike
 * (ADEV-156): header (name, blurb, count or Done-since picker), a scrolling body
 * that windows its cards past the shared threshold, the quick-add bar and the
 * empty state. Sizing is the list board's, so both boards read the same.
 */
import { Pill } from "@/components/ui/pill"
import React from "react"
import { AstridEmptyState } from "@/components/ui/astrid-empty-state"
import { BoardColumnQuickAdd } from "@/components/board-column-quick-add"
import { BoardColumnSymbol, EmpathyMarker } from "@/components/board-column-symbol"
import { boardColumnSymbol } from "@/lib/board-column-symbol"
import { BoardDoneSincePicker } from "@/components/board-done-since-picker"
import dynamic from "next/dynamic"
import { shouldVirtualizeTaskList } from "@/lib/virtualize-task-list"
import { boardColumnBlurb, boardColumnEmptyKey, boardColumnLabel } from "@/lib/board-column-labels"
import { EMPATHY_MARKER_BOX, empathyBoardArt } from "@/lib/empathy-art/board"
import { useTranslations } from "@/lib/i18n/client"
import type { QuickAddListPicker } from "@/lib/quick-add"
import type { DoneSince } from "@/lib/board-done-since"
import type { ProjectBoardColumn } from "@/lib/project-status"
import type { CreateTaskOptions } from "@/hooks/task-manager/create-task-options"
import type { Task, TaskList, User } from "@/types/task"
import { boardCardGap } from "@/lib/design/layout-tokens"

/** Touch is the comfortable density, as `@media (pointer: coarse)` decides it in components.css. */
function prefersCoarsePointer(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches
}

// Only a column past the virtualize threshold needs the windowing primitive, so it loads on
// demand rather than joining the list route's first load through the board (ADEV-156).
const VirtualizedTaskList = dynamic(
  () => import("@/components/TaskManager/MainContent/VirtualizedTaskList").then(module => module.VirtualizedTaskList),
  { ssr: false, loading: () => null },
)

/**
 * Scrollable body for a single board column (task a48b2d24). Each column owns
 * its own vertical scroll container, so virtualization is wired per-column here.
 * Board DnD is column-level (drop changes status; there is no within-column
 * manual reorder), so windowing the cards is safe.
 */
function BoardColumnBody({
  tasks,
  renderCard,
  emptyState,
  className,
  testId,
}: {
  tasks: Task[]
  renderCard: (task: Task) => React.ReactNode
  emptyState: React.ReactNode
  className: string
  testId?: string
}) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null)
  const virtualize = shouldVirtualizeTaskList(tasks.length, false)

  return (
    <div ref={scrollRef} className={className} data-testid={testId}>
      {virtualize ? (
        <VirtualizedTaskList
          tasks={tasks}
          scrollElementRef={scrollRef}
          renderRow={renderCard}
          estimateSize={64}
          // The density's board-card-gap, as the unwindowed column's CSS gap (ADEV-838 B10).
          gap={boardCardGap(prefersCoarsePointer())}
          testId="virtualized-board-column"
        />
      ) : (
        // An empty column centres its message in the well, as iOS does (ADEV-838 B12).
        <div className={tasks.length === 0 ? "board-column-cards board-column-cards-empty" : "board-column-cards"}>
          {tasks.map(task => (
            <React.Fragment key={task.id}>{renderCard(task)}</React.Fragment>
          ))}
          {tasks.length === 0 ? emptyState : null}
        </div>
      )}
    </div>
  )
}

interface BoardColumnProps {
  column: ProjectBoardColumn
  tasks: Task[]
  /** The list the empty state and its empathy art are keyed on. */
  list?: Pick<TaskList, "id" | "name">
  renderCard: (task: Task) => React.ReactNode
  isOneColumn?: boolean
  testId?: string
  columnIndex?: number
  /** Shown above the header: the project board names the row's list here on a phone. */
  lead?: React.ReactNode
  headerTestId?: string
  /** Replaces the header's `min-h-18`; the project board fixes it so a row's cells line up (ADEV-999). */
  headerSizeClassName?: string
  /** Replaces the list board's fill-the-column body, e.g. a fixed-height cell. */
  bodyClassName?: string
  bodyTestId?: string
  /** Done only: the period control (ADEV-133). Absent, the header shows a plain count. */
  doneSince?: DoneSince
  onDoneSinceChange?: (next: DoneSince) => void
  onDrop: (event: React.DragEvent<HTMLDivElement>) => void
  onDragOver?: (event: React.DragEvent<HTMLDivElement>) => void
  /** A phone's long-press drag is over this column; it fires no native drag events (ADEV-838 B12). */
  isTouchDragTarget?: boolean
  /** The quick-add bar's target; Done's adds a completed task (ADEV-1006). */
  quickAdd?: {
    listId: string | undefined
    lists: TaskList[]
    currentUser?: User | null
    onCreateTask: (title: string, options?: CreateTaskOptions) => Promise<string | null>
    /** The sheet's List row (ADEV-930): a project's flat board only; a lane is its list. */
    listPicker?: QuickAddListPicker
    testId?: string
  }
}

export function BoardColumn({
  column,
  tasks,
  list,
  renderCard,
  isOneColumn = false,
  testId,
  columnIndex,
  lead,
  headerTestId,
  headerSizeClassName = "min-h-18",
  bodyClassName = "board-column-body flex-1 overflow-y-auto scrollbar-hide",
  bodyTestId,
  doneSince,
  onDoneSinceChange,
  onDrop,
  onDragOver,
  isTouchDragTarget = false,
  quickAdd,
}: BoardColumnProps) {
  const { t } = useTranslations()
  const isDoneColumn = column.kind === "done"
  // Done says what it counts in its picker, not a blurb (ADEV-838 B5, iOS BoardColumnView.header).
  const blurb = isDoneColumn ? "" : boardColumnBlurb(column, t)
  const symbol = boardColumnSymbol(column)
  // The empty column's frame; a moving marker draws over the frame without its painted one (ADEV-604).
  const art = empathyBoardArt(list?.id, column, new Date())

  // A card dragged over an empty column hides its message, as iOS's `isTargeted` does (ADEV-838
  // B12). Enter and leave fire for every child, so count them; a drop or a drag's end resets.
  const dragDepth = React.useRef(0)
  const [isDragTarget, setDragTarget] = React.useState(false)
  React.useEffect(() => {
    if (!isDragTarget) return
    const reset = () => { dragDepth.current = 0; setDragTarget(false) }
    document.addEventListener("dragend", reset)
    document.addEventListener("drop", reset)
    return () => {
      document.removeEventListener("dragend", reset)
      document.removeEventListener("drop", reset)
    }
  }, [isDragTarget])

  return (
    <div
      data-testid={testId}
      data-column-index={columnIndex}
      data-column-kind={column.kind}
      data-drag-target={isDragTarget || isTouchDragTarget ? "true" : undefined}
      // No outline, header divider or add-field divider: iOS draws none (ADEV-838 B1).
      className={`board-column flex h-full snap-start min-h-0 flex-col theme-bg-secondary ${
        isOneColumn ? "w-full shrink-0" : "board-column-shared flex-1"
      }`}
      onDragEnter={() => {
        dragDepth.current += 1
        setDragTarget(true)
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (dragDepth.current === 0) setDragTarget(false)
      }}
      onDragOver={onDragOver ?? ((event) => event.preventDefault())}
      onDrop={(event) => {
        dragDepth.current = 0
        setDragTarget(false)
        onDrop(event)
      }}
    >
      {lead}
      <div
        className={`flex ${headerSizeClassName} shrink-0 items-start justify-between gap-2 board-column-header board-column-header-aligned`}
        data-testid={headerTestId}
      >
        <div className="flex min-w-0 items-start board-column-header-lead">
          <span className="board-column-symbol-slot h-5" data-testid="board-column-symbol-slot">
            {symbol ? <BoardColumnSymbol name={symbol} /> : null}
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {/* iOS's headline in the primary ink: a column name is content (ADEV-838 B3). */}
              <span className="board-column-title truncate theme-text-primary" data-testid="board-column-title">
                {boardColumnLabel(column, t)}
              </span>
            </div>
            {blurb ? <p className="mt-1 line-clamp-2 text-xs theme-text-secondary">{blurb}</p> : null}
          </div>
        </div>
        {isDoneColumn && doneSince && onDoneSinceChange ? (
          <BoardDoneSincePicker count={tasks.length} since={doneSince} onChange={onDoneSinceChange} />
        ) : (
          <Pill className="min-w-6 justify-center">{tasks.length}</Pill>
        )}
      </div>

      <BoardColumnBody
        tasks={tasks}
        className={bodyClassName}
        testId={bodyTestId}
        renderCard={renderCard}
        // Kept mounted while targeted and hidden by CSS ([data-drag-target]): unmounting the node
        // under the pointer on dragenter made Chromium drop the drag's target, so a drop with no
        // further move never fired (ADEV-838, e2e project-status-board into Waiting).
        emptyState={(
          <AstridEmptyState
            listType="default"
            listName={list?.name}
            message={t(boardColumnEmptyKey(column))}
            characterSrc={art?.marker?.bareSrc ?? art?.src}
            badge={art?.marker ? <EmpathyMarker kind={art.marker.kind} sprites={art.marker.sprites} box={EMPATHY_MARKER_BOX} /> : undefined}
            className="board-column-empty py-4"
            artClassName="board-empty-art"
            bubblePaddingClassName="board-empty-bubble"
          />
        )}
      />

      {!quickAdd ? null : (
        <BoardColumnQuickAdd
          listId={quickAdd.listId}
          lists={quickAdd.lists}
          column={column}
          currentUser={quickAdd.currentUser}
          onCreateTask={quickAdd.onCreateTask}
          listPicker={quickAdd.listPicker}
          testId={quickAdd.testId}
        />
      )}
    </div>
  )
}
