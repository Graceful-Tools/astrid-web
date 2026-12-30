"use client"

/**
 * The one add-task composer (ADEV-946). A surface hands it a context, `where it is`, and it
 * decides the rest: who the assignee picker offers, whether this person may add here at all, what
 * the card joins, and the keys.
 *
 *   <TaskComposer context={{ surface: 'list', listId }} layoutType="2-column" ... />
 *   <TaskComposer context={{ surface: 'boardColumn', listId, column }} ... />
 *
 * Where the bar sits is core's `placement` (ADEV-1157), not the caller's: a surface mounts the
 * composer once per place it could stand (`slot` "top" above the list, "bottom" below its column)
 * and the one core names draws; the other renders nothing.
 *
 * What it shows and does there is astrid-core's `composer` rule (ADEV-943), asked through
 * lib/composer-core.ts (ADEV-950): the gate, placement, placeholder, which list the new task's
 * defaults come from, the option rows (and the List row's choices) and what follows a create.
 * Until the browser door has loaded it draws the plain bar and the server stays the authority.
 *
 * No caller passes users, a permission gate or a key handler. Rendering stays in AddTaskInput
 * (components/add-task-input.tsx).
 */
import React from "react"
import { AddTaskInput, type AddTaskInputVariant } from "@/components/add-task-input"
import { CopyListButton } from "@/components/TaskManager/CopyListButton"
import type { CreateTaskOptions } from "@/hooks/task-manager/create-task-options"
import { useLoadedProjects } from "@/hooks/use-loaded-projects"
import { askComposer, type CoreComposer, type CoreWidthClass } from "@/lib/composer-core"
import { resolveProjectColumnCreate } from "@/lib/project-column-create"
import type { LayoutType, QuickAddListPicker } from "@/lib/quick-add"
import { composerMembers, type TaskComposerContext } from "@/lib/task-composer"
import type { TaskList, User } from "@/types/task"

export interface TaskComposerProps {
  context: TaskComposerContext
  /** Which of the surface's places this mount is: the composer draws only when core puts the bar here. */
  slot?: "top" | "bottom"
  /** The row the bar stands in when it draws in the top slot (the bottom slot's row is the composer's own). */
  rowClassName?: string
  rowTestId?: string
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

/** How much room the surface has: compact is the phone, wide the 3-column layout, regular the tablet. */
function widthClassOf(layoutType: LayoutType | undefined): CoreWidthClass {
  if (layoutType === "1-column") return "compact"
  return layoutType === "3-column" ? "wide" : "regular"
}

/** Core's placement, or the plain one until the door has answered. */
function variantOf(answer: CoreComposer | null, widthClass: CoreWidthClass): AddTaskInputVariant {
  const placement = answer?.placement ?? (widthClass === "compact" ? "fixedBottom" : "inline")
  return placement === "fixedBottom" ? "footer" : placement === "columnFooter" ? "columnFooter" : "inline"
}

export function TaskComposer({
  context,
  slot = "top",
  rowClassName,
  rowTestId,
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
  const { value, set: setValue } = draft ?? { value: ownDraft, set: setOwnDraft }

  const listId = context.listId
  const list = lists.find(candidate => candidate.id === listId) ?? (listMetadata?.id === listId ? listMetadata ?? undefined : undefined)
  const users = React.useMemo(() => composerMembers(lists, listId), [lists, listId])

  const { surface, column } = context
  const onOneList = surface === "list" || surface === "boardColumn"
  // A project's destinations are the lists its List row offers; with one list there is no row.
  const destinations = onOneList ? undefined : listPicker?.choices ?? (list ? [list] : [])
  const statusRole = column ? resolveProjectColumnCreate(column, listId).statusRole : undefined
  const widthClass = widthClassOf(layoutType)
  // A list does not say who is in its project, and they may add to it (ADEV-1526).
  const projects = useLoadedProjects()
  const answer = askComposer({
    surface,
    list: onOneList ? list : undefined,
    lists: destinations,
    projects,
    statusRole,
    userId: currentUser?.id,
    widthClass,
  })
  const variant = variantOf(answer, widthClass)

  // No answer yet, nobody signed in yet, or no list to gate on (My Tasks, a view not loaded) is
  // not a refusal: the server is the authority.
  const knowsWhere = onOneList ? Boolean(list) : Boolean(destinations?.length)
  const refused = Boolean(answer && currentUser?.id && knowsWhere && !answer.canAdd)
  const access = !refused
    ? "compose"
    // Copy List is the list view's: a board column on the same list offers nothing.
    : surface === "list" && (answer?.copyOnly || isViewingFromFeatured)
      ? "copy"
      : "none"

  const create = (title: string, options?: CreateTaskOptions) => {
    // The composer stays for the next one wherever core says it does.
    const opened = answer?.afterCreate === "stay" ? { ...options, navigateToDetail: false } : options
    return onCreateTask(
      title,
      surface === "list"
        ? opened
        : { ...opened, ...(column ? resolveProjectColumnCreate(column, listId) : listId ? { listIds: [listId] } : {}) },
    )
  }

  if (access === "none") return null
  if ((variant === "columnFooter") !== (slot === "bottom")) return null
  const row = variant === "columnFooter" ? "px-4 py-3 theme-border border-t" : rowClassName
  if (access === "copy") {
    return (
      <div
        data-testid={rowTestId}
        className={variant === "footer" ? "fixed bottom-0 left-0 right-0 bg-theme-surface border-t border-theme-surface p-4 z-30" : row}
      >
        <CopyListButton onCopy={() => list && onCopyList?.(list.id)} />
      </div>
    )
  }

  // The List row is core's: offered only where there is somewhere to choose, in core's order.
  const listRow = answer?.rows.find(row => row.id === "list")
  const offered = listRow?.choices && listPicker
    ? listRow.choices.flatMap(choice => listPicker.choices.filter(candidate => candidate.id === choice.id))
    : undefined
  const pickable = answer ? (listRow && offered ? { ...listPicker!, choices: offered } : undefined) : listPicker

  return (
    <div data-testid={rowTestId} className={row}>
      <AddTaskInput
        variant={variant}
        layoutType={layoutType}
        selectedListId={answer?.defaults.listId ?? listId ?? ""}
        availableLists={lists}
        listPicker={pickable}
        availableUsers={users}
        currentUser={currentUser ?? undefined}
        quickTaskInput={value}
        setQuickTaskInput={setValue}
        onCreateTask={create}
        isSessionReady={isSessionReady}
        placeholder={answer ? { key: answer.placeholder.key, params: answer.placeholder.listName ? { list: answer.placeholder.listName } : undefined } : undefined}
        className={className}
      />
    </div>
  )
}
