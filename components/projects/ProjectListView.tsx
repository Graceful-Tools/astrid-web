"use client"

/**
 * The project in list view (ADEV-710): one long list of the tasks of the project's lists, or —
 * sorted by List — a section per list. astrid-core decides which tasks, in what order, in which
 * section and which list chips each row carries (lib/project-view.ts); this draws them.
 *
 * Every row carries the chips core names (every list the viewer can see, the project's first,
 * a section's own list left out) and the status pill the list shows for a board's task. The
 * composer says where a new task will go and lets the person pick another list.
 */
import React from "react"
import { Star } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { TaskRowContent } from "@/components/task-row-content"
import { taskBoardStatus } from "@/lib/task-board-status"
import { useTranslations } from "@/lib/i18n/client"
import type { ProjectViewGroup } from "@/lib/project-view"
import type { ProjectBoardColumn } from "@/lib/project-status"
import type { ClickModifiers } from "@/lib/selection"
import type { CreateTaskOptions } from "@/hooks/task-manager/create-task-options"
import type { Task, TaskList, User } from "@/types/task"

interface ProjectListViewProps {
  projectId: string
  groups: ProjectViewGroup[]
  tasks: Task[]
  lists: TaskList[]
  /** The project's lists, in the order its rows have them: what a new task may go to. */
  rows: TaskList[]
  columns: ProjectBoardColumn[]
  currentUser?: User | null
  selectedTaskId?: string | null
  defaultListId: string | null
  /** Where core says a task added with no group goes. */
  newTaskListId: string | null
  onSetDefaultList?: (listId: string) => void
  onOpenTask?: (taskId: string, anchor?: HTMLElement, modifiers?: ClickModifiers) => void
  onUpdateTask: (task: Task) => void
  onCreateTask: (title: string, options?: CreateTaskOptions) => Promise<string | null>
}

export function ProjectListView({
  projectId,
  groups,
  tasks,
  lists,
  rows,
  columns,
  currentUser,
  selectedTaskId,
  defaultListId,
  newTaskListId,
  onSetDefaultList,
  onOpenTask,
  onUpdateTask,
  onCreateTask,
}: ProjectListViewProps) {
  const { t } = useTranslations()
  const byId = React.useMemo(() => new Map(tasks.map(task => [task.id, task])), [tasks])
  const listsById = React.useMemo(() => new Map(lists.map(list => [list.id, list])), [lists])
  const [title, setTitle] = React.useState("")
  // The person's pick in the composer; none = where core says a task goes.
  const [picked, setPicked] = React.useState<string | null>(null)
  const target = picked ?? newTaskListId
  const targetList = target ? listsById.get(target) : undefined
  const board = React.useMemo(() => ({ projectId, columns }), [projectId, columns])
  const statusSource = React.useMemo(() => ({ lists, board }), [lists, board])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    const text = title.trim()
    if (!text) return
    setTitle("")
    await onCreateTask(text, target ? { listIds: [target] } : undefined)
  }

  const renderRow = (taskId: string, group: ProjectViewGroup) => {
    const task = byId.get(taskId)
    if (!task) return null
    // The chips are core's: its lists in its order, not the task's own order.
    const chipIds = group.chips[taskId] ?? []
    const chipLists = chipIds.map(id => listsById.get(id)).filter((list): list is TaskList => Boolean(list))
    const shown = { ...task, lists: chipLists } as Task
    return (
      <li
        key={task.id}
        data-testid={`project-list-row-${task.id}`}
        className={`flex cursor-pointer items-start gap-3 border-b theme-border px-4 py-2 ${selectedTaskId === task.id ? "theme-bg-secondary" : ""}`}
        onClick={event => onOpenTask?.(task.id, event.currentTarget, { shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey } as ClickModifiers)}
      >
        <TaskRowContent
          task={shown}
          currentUserId={currentUser?.id}
          isSelected={selectedTaskId === task.id}
          onBoard
          currentListId={group.listId}
          boardStatus={taskBoardStatus({ ...task, lists: task.lists }, statusSource)}
          onToggleComplete={() => onUpdateTask({ ...task, completed: !task.completed })}
          onCopyPublic={() => {}}
        />
      </li>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="project-list-view">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {groups.map(group => {
          const list = group.listId ? listsById.get(group.listId) : undefined
          return (
            <section key={group.listId ?? "flat"} data-testid={`project-list-section-${group.listId ?? "flat"}`}>
              {list && (
                <header className="flex items-center justify-between gap-2 border-b theme-border theme-bg-secondary px-4 py-1.5">
                  <h3 className="truncate text-sm font-semibold">{list.name}</h3>
                  {onSetDefaultList && (
                    <DefaultListMark
                      name={list.name}
                      isDefault={defaultListId === list.id}
                      onSelect={() => onSetDefaultList(list.id)}
                    />
                  )}
                </header>
              )}
              <ul>{group.taskIds.map(id => renderRow(id, group))}</ul>
            </section>
          )
        })}
      </div>
      <form onSubmit={submit} className="flex items-center gap-2 border-t theme-border px-4 py-2" data-testid="project-list-composer">
        <Input
          value={title}
          onChange={event => setTitle(event.target.value)}
          placeholder={t("tasks.addTask")}
          aria-label={t("tasks.addTask")}
          data-testid="project-list-composer-input"
          className="h-8 flex-1 text-sm"
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="sm" data-testid="project-list-composer-list">
              {targetList ? t("projectMode.newTaskGoesTo", { name: targetList.name }) : t("projectMode.filterAllLists")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-80 overflow-y-auto">
            {rows.map(row => (
              <DropdownMenuItem key={row.id} data-testid={`project-list-composer-pick-${row.id}`} onSelect={() => setPicked(row.id)}>
                {row.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </form>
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
