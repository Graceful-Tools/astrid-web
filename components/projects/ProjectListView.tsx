"use client"

/**
 * The project in list view (ADEV-710): one long list of the tasks of the project's lists, or —
 * sorted by List — a section per list. astrid-core decides which tasks, in what order, in which
 * section and which list chips each row carries (lib/project-view.ts); this draws them.
 *
 * It is the list view, not a look-alike (ADEV-822, Jon: "Projects should be the same as a list
 * view"): each row is the list's own `TaskRow` and the composer is the list's own `AddTaskInput`,
 * placed where a list places it. The one difference is that a row names every list it is in, since
 * no list is the view's own; a section, being its list, leaves that one out as a list does.
 */
import React from "react"
import { Star } from "lucide-react"
import { Button } from "@/components/ui/button"
import { TaskComposer } from "@/components/TaskComposer"
import { TaskRow } from "@/components/TaskManager/MainContent/TaskRow"
import { useTaskRowController } from "@/hooks/task-manager/useTaskRowController"
import { useLayoutType } from "@/hooks/use-layout-type"
import { useTranslations } from "@/lib/i18n/client"
import type { QuickAddListPicker } from "@/lib/quick-add"
import type { ProjectViewGroup } from "@/lib/project-view"
import type { ProjectBoardColumn } from "@/lib/project-status"
import type { ClickModifiers } from "@/lib/selection"
import type { TaskDragCapability } from "@/lib/touch-drag-sort"
import type { CreateTaskOptions } from "@/hooks/task-manager/create-task-options"
import type { Task, TaskList, User } from "@/types/task"
import { ProjectEmptyState } from "./ProjectEmptyState"

interface ProjectListViewProps {
  projectId: string
  groups: ProjectViewGroup[]
  tasks: Task[]
  lists: TaskList[]
  columns: ProjectBoardColumn[]
  currentUser?: User | null
  selectedTaskId?: string | null
  defaultListId: string | null
  /** Where core says a task added with no group goes. */
  newTaskListId: string | null
  /** Whether a filter hides the project's tasks, for when there is no row to draw. */
  filtered?: boolean
  /** The quick-add sheet's List row (ADEV-930); absent for a project with one list. */
  listPicker?: QuickAddListPicker
  /** Phone width: the add-task box sits at the foot, as it does on a list. */
  isOneColumn?: boolean
  /** The "Filtered" line, drawn between the add box and the tasks, as on a list (ADEV-1707). */
  filteredLine?: React.ReactNode
  onSetDefaultList?: (listId: string) => void
  onOpenTask?: (taskId: string, anchor?: HTMLElement, modifiers?: ClickModifiers) => void
  onUpdateTask: (task: Task) => void
  onCopyTask?: (taskId: string, targetListId?: string, includeComments?: boolean) => Promise<void>
  /** What a full swipe on a row performs (ADEV-1089); absent, the rows have no swipe. */
  onCreateTask: (title: string, options?: CreateTaskOptions) => Promise<string | null>
}

// The project has no hand-arranged order (spec rule 6), so its rows are never dragged to reorder.
const NO_DRAG: TaskDragCapability = { touchDrag: false, html5Drag: false }
const noop = () => {}
const registerNothing = () => noop
const noPlaceholder = () => null

export function ProjectListView({
  projectId,
  groups,
  tasks,
  lists,
  columns,
  currentUser,
  selectedTaskId,
  defaultListId,
  newTaskListId,
  filtered,
  listPicker,
  isOneColumn = false,
  filteredLine,
  onSetDefaultList,
  onOpenTask,
  onUpdateTask,
  onCopyTask,
  onCreateTask,
}: ProjectListViewProps) {
  const byId = React.useMemo(() => new Map(tasks.map(task => [task.id, task])), [tasks])
  const listsById = React.useMemo(() => new Map(lists.map(list => [list.id, list])), [lists])
  const taskMeasurementsRef = React.useRef(new Map<string, number>())
  const board = React.useMemo(() => ({ projectId, lists, columns }), [projectId, lists, columns])
  const statusSource = React.useMemo(() => ({ lists, board }), [lists, board])
  const session = React.useMemo(() => ({ user: currentUser ?? undefined }), [currentUser])

  const controller = useTaskRowController({
    selectedTaskId: selectedTaskId ?? "",
    activeDragTaskId: null,
    dragTargetTaskId: null,
    dragTargetPosition: null,
    manualSortActive: false,
    manualSortPreviewActive: false,
    effectiveSession: session,
    // TaskRow hands over the click as a third argument, as it does to the list's handler.
    handleTaskClick: React.useCallback(async (taskId: string, anchor?: HTMLElement, event?: React.MouseEvent) => {
      onOpenTask?.(taskId, anchor, event ? { shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey } as ClickModifiers : undefined)
    }, [onOpenTask]) as (taskId: string, anchor?: HTMLElement) => Promise<void>,
    handleToggleTaskComplete: React.useCallback(async (taskId: string) => {
      const task = byId.get(taskId)
      if (task) onUpdateTask({ ...task, completed: !task.completed })
    }, [byId, onUpdateTask]),
    handleCopyTask: React.useCallback(async (taskId: string, targetListId?: string, includeComments?: boolean) => {
      await onCopyTask?.(taskId, targetListId, includeComments)
    }, [onCopyTask]),
    handleTaskDragStart: noop,
    handleTaskDragHover: noop,
    handleTaskDragLeaveTask: noop,
    handleTaskDragEnd: noop,
    handleUpdateTask: onUpdateTask,
  })

  // Where the bar stands is core's `placement` (ADEV-1157): a tablet's `columnFooter` is below the list.
  const viewportLayout = useLayoutType()
  const layoutType = isOneColumn ? "1-column" : viewportLayout === "1-column" ? "2-column" : viewportLayout
  const composer = (slot: "top" | "bottom") => (
    <TaskComposer
      context={{ surface: "project", projectId, listId: newTaskListId ?? undefined }}
      slot={slot}
      rowTestId="project-list-composer"
      rowClassName={isOneColumn ? undefined : "px-4 py-5 theme-border border-b"}
      layoutType={layoutType}
      lists={lists}
      listPicker={listPicker}
      currentUser={currentUser}
      onCreateTask={onCreateTask}
    />
  )

  const renderRow = (taskId: string, group: ProjectViewGroup) => {
    const task = byId.get(taskId)
    if (!task) return null
    // The chips are core's: its lists in its order, not the task's own order.
    const chipLists = (group.chips[taskId] ?? []).map(id => listsById.get(id)).filter((list): list is TaskList => Boolean(list))
    return (
      <div key={task.id} data-testid={`project-list-row-${task.id}`}>
        <TaskRow
          task={{ ...task, lists: chipLists } as Task}
          isSubtask={!!task.parentTaskId}
          controller={controller}
          isMobile={isOneColumn}
          isTouchManualSort={false}
          dragCapability={NO_DRAG}
          draggingTaskMetrics={null}
          registerTaskRow={registerNothing}
          taskMeasurementsRef={taskMeasurementsRef}
          renderManualPlaceholderRow={noPlaceholder}
          setDraggingTaskMetrics={noop}
          startMobileDrag={noop}
          board={board}
          boardStatusSource={statusSource}
          currentListId={group.listId}
        />
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="project-list-view">
      {!isOneColumn && composer("top")}
      {filteredLine}
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-hide task-list-container">
        <div className={isOneColumn ? "px-2 pb-60 pt-2" : "p-4"}>
          {groups.map(group => {
            const list = group.listId ? listsById.get(group.listId) : undefined
            return (
              <section key={group.listId ?? "flat"} className="mb-4" data-testid={`project-list-section-${group.listId ?? "flat"}`}>
                {list && (
                  <header className="mb-2 flex items-center justify-between gap-2 px-1">
                    <h3 className="truncate text-sm font-semibold theme-text-secondary">{list.name}</h3>
                    {onSetDefaultList && (
                      <DefaultListMark
                        name={list.name}
                        isDefault={defaultListId === list.id}
                        onSelect={() => onSetDefaultList(list.id)}
                      />
                    )}
                  </header>
                )}
                <div className="space-y-2.5">{group.taskIds.map(id => renderRow(id, group))}</div>
              </section>
            )
          })}
          {groups.every(group => group.taskIds.length === 0) && (
            // A project with no tasks said nothing; the words are core's `emptyState` rule (ADEV-952).
            // The empty state has its own margin, so the rows' padding is given back (ADEV-1347).
            <div className={isOneColumn ? "-mx-2" : "-mx-4"} data-testid="project-list-empty">
              <ProjectEmptyState
                listCount={lists.length} filtered={filtered}
                lists={lists} newTaskListId={newTaskListId} listPicker={listPicker} currentUserId={currentUser?.id}
              />
            </div>
          )}
        </div>
      </div>
      {isOneColumn ? composer("top") : composer("bottom")}
    </div>
  )
}

/** The star that marks (and sets) the project's default list; also drawn on a board's row header. */
export function DefaultListMark({ name, isDefault, onSelect, className = "" }: {
  name: string
  isDefault: boolean
  onSelect: () => void
  className?: string
}) {
  const { t } = useTranslations()
  const label = isDefault ? t("projectMode.defaultList") : t("projectMode.makeDefaultList", { name })
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={`h-6 w-6 shrink-0 p-0 text-current opacity-80 hover:opacity-100 ${className}`}
      aria-label={label}
      aria-pressed={isDefault}
      title={label}
      data-testid={`project-default-list-${isDefault ? "on" : "off"}`}
      onClick={event => {
        event.stopPropagation()
        if (!isDefault) onSelect()
      }}
    >
      <Star className="h-4 w-4" fill={isDefault ? "currentColor" : "none"} aria-hidden="true" />
    </Button>
  )
}
