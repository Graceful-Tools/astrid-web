"use client"

/**
 * The one add-task composer (ADEV-946). A surface hands it a context, `where it is`, and it
 * decides the rest: who the assignee picker offers, whether this person may add here at all
 * (lib/task-composer.ts, through lib/list-permissions.ts), what the card joins, and the keys.
 *
 *   <TaskComposer context={{ surface: 'list', listId }} variant="inline" ... />
 *   <TaskComposer context={{ surface: 'boardColumn', listId, column }} variant="inline" ... />
 *
 * No caller passes users, a permission gate or a key handler. Rendering stays in AddTaskInput
 * (components/add-task-input.tsx). Where two surfaces used to disagree the list view's behaviour won (named in the PR).
 */
import React from "react"
import { AddTaskInput, type AddTaskInputVariant } from "@/components/add-task-input"
import { CopyListButton } from "@/components/TaskManager/CopyListButton"
import type { CreateTaskOptions } from "@/hooks/task-manager/create-task-options"
import { resolveProjectColumnCreate } from "@/lib/project-column-create"
import type { LayoutType, QuickAddListPicker } from "@/lib/quick-add"
import { composerAccess, composerMembers, type TaskComposerContext } from "@/lib/task-composer"
import type { TaskList, User } from "@/types/task"

export interface TaskComposerProps {
  context: TaskComposerContext
  variant: AddTaskInputVariant
  lists: TaskList[]
  currentUser?: User | null
  onCreateTask: (title: string, options?: CreateTaskOptions) => Promise<string | null>
  /** Only the list view shares its draft across layouts; every other surface keeps its own. */
  draft?: { value: string; set: (value: string) => void }
  isSessionReady?: boolean
  layoutType?: LayoutType
  className?: string
  listPicker?: QuickAddListPicker
  /** The list view, when it is open on a list the lists array may not hold (a followed public list). */
  listMetadata?: TaskList | null
  isViewingFromFeatured?: boolean
  /** What a read-only public list offers instead of the bar. */
  onCopyList?: (listId: string) => void
}

export function TaskComposer({
  context,
  variant,
  lists,
  currentUser,
  onCreateTask,
  draft,
  isSessionReady = true,
  layoutType,
  className,
  listPicker,
  listMetadata,
  isViewingFromFeatured,
  onCopyList,
}: TaskComposerProps) {
  const [ownDraft, setOwnDraft] = React.useState("")
  const value = draft?.value ?? ownDraft
  const setValue = draft?.set ?? setOwnDraft

  const listId = context.listId
  const list = [...lists, listMetadata].find(candidate => candidate?.id === listId) ?? undefined
  const users = React.useMemo(() => composerMembers(lists, listId), [lists, listId])
  const access = composerAccess({ surface: context.surface, list, user: currentUser, isViewingFromFeatured })

  const isColumn = Boolean(context.column)
  const create = (title: string, options?: CreateTaskOptions) => {
    if (context.surface === "list") return onCreateTask(title, options)
    if (context.column) return onCreateTask(title, { ...options, ...resolveProjectColumnCreate(context.column, listId) })
    return onCreateTask(title, { ...options, ...(listId ? { listIds: [listId] } : {}) })
  }

  if (access === "none") return null
  if (access === "copy") {
    return (
      <div className={variant === "footer" ? "fixed bottom-0 left-0 right-0 bg-theme-surface border-t border-theme-surface p-4 z-30" : undefined}>
        <CopyListButton onCopy={() => list && onCopyList?.(list.id)} />
      </div>
    )
  }

  return (
    <div>
      <AddTaskInput
        variant={variant}
        layoutType={layoutType}
        selectedListId={listId ?? ""}
        availableLists={lists}
        listPicker={listPicker}
        availableUsers={users}
        currentUser={currentUser ?? undefined}
        quickTaskInput={value}
        setQuickTaskInput={setValue}
        onCreateTask={create}
        isSessionReady={isSessionReady}
        placeholderKey={isColumn ? "tasks.board.addTaskPlaceholder" : undefined}
        className={className}
      />
    </div>
  )
}
