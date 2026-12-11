"use client"

/**
 * The multi-list project board (AWTD-1660): each chosen list is a row, the
 * project's status columns stay columns, and a card dragged to another column
 * moves exactly as it does on a list's own board (`applyProjectColumnTo`, the
 * shared planner). A card opens its details as a list row does, through
 * `onOpenTask` — beside the card as a callout, never in place (AITD-679).
 *
 * Each cell ends in the list board's add-task box (AWTD-1675). A new card joins
 * the cell's own row (its list) and its column's status, so "add here" means
 * here. Someone else's card opens the same options sheet as on a list board.
 *
 * Every row is the same height (ADEV-4): one fixed height, and each cell
 * scrolls its own cards inside it as a list board's column does, so a busy list
 * cannot stretch its row past the others. In one-column (mobile) mode the board
 * is the list board's snap carousel: each column header and cell is as wide as
 * the scroller and snaps to its start. A scroller-wide cell leaves no room for
 * the row-header column, so each cell names its row's list instead.
 *
 * The row header is a narrow card in its list's colour (ADEV-22): the list's
 * image, the name wrapped, and a count for every column. The column headers
 * stick to the top of the scroller so they stay visible on a long board.
 *
 * Rows are chosen per person and saved on the server
 * (`useProjectBoardRows`): drag a list from the sidebar onto the board, or use
 * Add list, and × on a row header removes it. Loaded lazily from
 * components/TaskManager/lazy-panels.tsx, so none of this is first-load JS.
 */
import React from "react"
import { KanbanSquare, ListChecks, Plus, Settings, X } from "lucide-react"
import { ProjectListView, DefaultListMark } from "@/components/projects/ProjectListView"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { SORT_BY_OPTIONS } from "@/components/list-settings/filter-options"
import {
  askNewTaskListId,
  askProjectView,
  NO_SAVED_VIEW,
  PROJECT_LIST_SORT,
  projectViewCoreReady,
  projectViewFallback,
  subscribeProjectViewCore,
} from "@/lib/project-view"
import { BoardCard } from "@/components/board-card"
import { floatAttentionFirst } from "@/lib/task-attention"
import { BoardColumn } from "@/components/board-column"
import { useDoneSince } from "@/hooks/use-done-since"
import { filterDoneSince } from "@/lib/board-done-since"
import { applyBoardLiveFilters, type BoardLiveFilters } from "@/lib/board-live-filters"
import type { CreateTaskOptions } from "@/hooks/task-manager/create-task-options"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ProjectGroupDialog } from "@/components/projects/ProjectGroupDialog"
import dynamic from "next/dynamic"

// Opened only from the gear, so it loads with the click rather than with the board.
const ListSettingsPopover = dynamic(
  () => import("@/components/list-settings-popover").then(module => module.ListSettingsPopover),
  { ssr: false, loading: () => null },
)
import { useLoadedProjects } from "@/hooks/use-loaded-projects"
import { updateLoadedProject } from "@/lib/client-projects"
import { DEFAULT_LIST_COLOR } from "@/lib/brand/colors"
import { PriorityAssigneePicker } from "@/components/priority-assignee-picker"
import { useCompletionConfirmation } from "@/components/completion-confirmation"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { isSomeoneElsesTask } from "@/lib/task-leading-control"
import { useTranslations } from "@/lib/i18n/client"
import { useProjectCustomStates } from "@/hooks/useProjectCustomStates"
import { useProjectBoardRows } from "@/hooks/use-project-board-rows"
import {
  applyProjectColumnTo,
  getProjectBoardColumns,
  getTaskProjectColumnId,
  type ProjectBoardColumn,
} from "@/lib/project-status"
import {
  addBoardRow,
  boardRowCandidates,
  boardRowTextColor,
  buildSwimlanes,
  PROJECT_BOARD_LIST_DRAG_TYPE,
  readDraggedListId,
  removeBoardRow,
  resolveBoardRows,
} from "@/lib/project-board-rows"
import type { ClickModifiers } from "@/lib/selection"
import { useCarriedColumnMove } from "@/hooks/task-manager/useCarriedColumnMove"
import type { Task, TaskList, User } from "@/types/task"

export interface ProjectBoardProps {
  projectId: string
  projectName: string
  /** Owner or project admin: the board offers Project settings (ADEV-54). */
  canEditSettings?: boolean
  lists: TaskList[]
  allTasks: Task[]
  currentUser?: User | null
  onUpdateTask: (task: Task) => void
  onCreateTask: (title: string, options?: CreateTaskOptions) => Promise<string | null>
  /** Offered only where the person may create a list in this project (the sidebar's rule). */
  onCreateListInProject?: (name: string, projectId: string) => Promise<void> | void
  /** Opens a card's details as a list row does, anchored to the card (AITD-679). */
  onOpenTask?: (taskId: string, anchor?: HTMLElement, modifiers?: ClickModifiers) => void
  /** The task whose details are open, so its card reads as selected. */
  selectedTaskId?: string | null
  /** Phone width: the columns become a snap carousel, one at a time (ADEV-4). */
  isOneColumn?: boolean
  /** The Sort & Filters set on the view, applied to every row (ADEV-145, ADEV-156). */
  liveFilters?: BoardLiveFilters & { sortBy?: string }
  /**
   * What list settings need (ADEV-477). With it the gear opens the list's own settings when the
   * board shows one list; without it the gear always opens the group dialog.
   */
  listSettings?: {
    availableUsers: User[]
    canEditList: (list: TaskList) => boolean
    onUpdate: (list: TaskList) => void
    onDelete: (listId: string) => void
    onLeave?: (list: TaskList, isOwnerLeaving?: boolean) => void
    onStatusesChanged?: () => void
  }
}

export function ProjectBoard({
  projectId,
  projectName,
  canEditSettings = false,
  lists,
  allTasks,
  currentUser,
  onUpdateTask,
  onCreateTask,
  onCreateListInProject,
  onOpenTask,
  selectedTaskId = null,
  isOneColumn = false,
  liveFilters,
  listSettings,
}: ProjectBoardProps) {
  const { t } = useTranslations()
  const [doneSince, setDoneSince] = useDoneSince(currentUser?.id, projectId)
  const customStates = useProjectCustomStates(projectId)
  const columns = React.useMemo(() => getProjectBoardColumns(customStates), [customStates])
  const { listIds, view = NO_SAVED_VIEW, loaded, saveFailed, save, saveView } = useProjectBoardRows(projectId)
  const [groupOpen, setGroupOpen] = React.useState(false)
  const [settingsListId, setSettingsListId] = React.useState<string | null>(null)
  // The same fields as Settings → Projects: the colour comes from the loaded project.
  const loadedProject = useLoadedProjects().find(project => project.id === projectId)
  const [isListDragOver, setIsListDragOver] = React.useState(false)
  const [newListName, setNewListName] = React.useState<string | null>(null)
  const [optionsTaskId, setOptionsTaskId] = React.useState<string | null>(null)

  const rows = React.useMemo(() => resolveBoardRows(listIds, projectId, lists), [listIds, projectId, lists])
  const rowIds = React.useMemo(() => rows.map(row => row.id), [rows])
  // The list the view is filtered to joins the Sort & Filters set on the header (ADEV-710).
  const filters = React.useMemo(() => {
    const inLists = view.filterInLists ?? liveFilters?.inLists ?? null
    if (!liveFilters) return inLists ? { priority: [], assignee: [], dueDate: "all" as const, inLists } : undefined
    return { ...liveFilters, inLists }
  }, [liveFilters, view.filterInLists])
  const lanes = React.useMemo(() => buildSwimlanes(rows, allTasks, columns, { liveFilters: filters }), [rows, allTasks, columns, filters])

  const coreReady = React.useSyncExternalStore(subscribeProjectViewCore, projectViewCoreReady, () => false)
  // The board is the web default at every width, as it was before the view switch (ADEV-710).
  const wide = true
  const viewTasks = React.useMemo(() => applyBoardLiveFilters(allTasks, filters), [allTasks, filters])
  const answer = React.useMemo(
    () => (coreReady && loaded
      ? askProjectView({
          projectId,
          savedListIds: listIds,
          lists,
          tasks: viewTasks,
          // The filter is already applied above, in the header's own terms.
          saved: { ...view, filterInLists: null },
          customStates,
          currentUserId: currentUser?.id,
          wide,
        })
      : null),
    [coreReady, loaded, projectId, listIds, lists, viewTasks, view, customStates, currentUser?.id, wide],
  )
  const mode = view.viewMode ?? answer?.viewMode ?? (wide ? "board" : "list")
  const sortBy = view.sortBy ?? answer?.sortBy ?? (wide ? PROJECT_LIST_SORT : null)
  const defaultListId = view.defaultListId ?? answer?.defaultListId ?? rows[0]?.id ?? null
  const newTaskListId = React.useMemo(
    () => (coreReady
      ? askNewTaskListId({ projectId, savedListIds: listIds, lists, filterInLists: filters?.inLists, defaultListId: view.defaultListId })
      : null) ?? defaultListId,
    [coreReady, projectId, listIds, lists, filters?.inLists, view.defaultListId, defaultListId],
  )
  const tasksById = React.useMemo(() => new Map(allTasks.map(task => [task.id, task])), [allTasks])
  const listsById = React.useMemo(() => new Map(lists.map(list => [list.id, list])), [lists])
  // Sorted by List the board is the lane board; any other sort is one board for the project.
  const flatGroup = mode === "board" && sortBy !== PROJECT_LIST_SORT && answer && !answer.grouped ? answer.groups[0] : undefined
  // The list view draws before core can answer, and where it never does (ADEV-822): it was blank.
  const listGroups = React.useMemo(
    () => (mode !== "list" ? null : answer?.groups ?? projectViewFallback(rowIds, lists, viewTasks)),
    [mode, answer, rowIds, lists, viewTasks],
  )
  const candidates = React.useMemo(() => boardRowCandidates(lists, rowIds), [lists, rowIds])

  // One list on the board: the gear is that list's settings. Several: the group dialog (ADEV-477).
  const settingsList = settingsListId ? lists.find(list => list.id === settingsListId) : undefined
  const openGear = () => {
    if (listSettings && rows.length === 1) setSettingsListId(rows[0].id)
    else setGroupOpen(true)
  }

  const addRow = (listId: string) => {
    if (!lists.some(list => list.id === listId)) return
    void save(addBoardRow(rowIds, listId))
  }
  const removeRow = (listId: string) => void save(removeBoardRow(rowIds, listId))

  const createdListRef = React.useRef<{ name: string; known: Set<string> } | null>(null)
  React.useEffect(() => {
    const created = createdListRef.current
    if (!created || !loaded) return
    const fresh = lists.find(
      list => list.projectId === projectId && list.name === created.name && !created.known.has(list.id),
    )
    if (!fresh) return
    createdListRef.current = null
    if (!rowIds.includes(fresh.id)) void save(addBoardRow(rowIds, fresh.id))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lists, loaded])

  // A drop or the sheet's state: Done asks first when the task is not yours,
  // and nothing moves until the answer (ADEV-71).
  const completion = useCompletionConfirmation(currentUser?.id)
  const carriedMove = useCarriedColumnMove({ tasks: allTasks, lists, currentUser })
  const moveTask = (taskId: string, column: ProjectBoardColumn) => {
    const task = allTasks.find(candidate => candidate.id === taskId)
    // Dragging one of several selected cards carries the rest (ADEV-705).
    if (task && carriedMove(taskId, column, picked => applyProjectColumnTo(picked, column.id, columns, lists, onUpdateTask))) return
    if (task) completion.requestColumnMove(task, column, () => applyProjectColumnTo(task, column.id, columns, lists, onUpdateTask))
  }

  const optionsTask = optionsTaskId ? allTasks.find(candidate => candidate.id === optionsTaskId) : undefined

  const isListDrag = (event: React.DragEvent) => Array.from(event.dataTransfer.types).includes(PROJECT_BOARD_LIST_DRAG_TYPE)

  // Overflow from a row inside the scroller does not count the scroller's end
  // padding, so without this the last column stops a padding short of its snap
  // point. The row's gap plus this quarter-rem is the scroller's 1rem padding.
  const snapTail = isOneColumn ? <div className="w-1 shrink-0" aria-hidden="true" /> : null

  const rowLabel = (lane: (typeof lanes)[number]) => {
    return (
      <>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {lane.list.imageUrl && (
            <img src={lane.list.imageUrl} alt="" className="h-6 w-6 shrink-0 rounded object-cover" />
          )}
          <div className="min-w-0 truncate text-sm font-semibold leading-tight">{lane.list.name}</div>
        </div>
        <DefaultListMark
          name={lane.list.name}
          isDefault={defaultListId === lane.list.id}
          onSelect={() => void saveView({ defaultListId: lane.list.id })}
        />
        <Button
          variant="ghost"
          size="sm"
          className="h-6 w-6 shrink-0 p-0 text-current opacity-80 hover:bg-black/10 hover:opacity-100"
          aria-label={t("projectMode.boardRemoveRow", { name: lane.list.name })}
          title={t("projectMode.boardRemoveRow", { name: lane.list.name })}
          data-testid={`project-board-remove-${lane.list.id}`}
          onClick={() => removeRow(lane.list.id)}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </>
    )
  }

  // The header card is the list's colour, with text chosen for contrast on it.
  const rowHeaderStyle = (lane: (typeof lanes)[number]): React.CSSProperties | undefined => {
    const color = lane.list.color
    const text = boardRowTextColor(color)
    return text ? { backgroundColor: color, color: text, borderColor: color } : undefined
  }

  return (
    <div
      className={`flex h-full min-w-0 flex-1 flex-col theme-bg-primary ${isListDragOver ? "ring-2 ring-inset ring-brand" : ""}`}
      data-testid="project-board"
      onDragOver={(event) => {
        if (!isListDrag(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = "copy"
        setIsListDragOver(true)
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setIsListDragOver(false)
      }}
      onDrop={(event) => {
        setIsListDragOver(false)
        const listId = readDraggedListId(event.dataTransfer)
        if (!listId) return
        event.preventDefault()
        addRow(listId)
      }}
    >
      {/* No project-name heading: TaskManagerHeader already names the project (ADEV-63). */}
      <div className="flex flex-wrap items-center justify-end gap-3 border-b theme-border px-4 py-3">
        <div className="flex shrink-0 items-center gap-2" data-testid="project-view-controls">
        <div className="flex rounded-md border theme-border theme-bg-secondary p-0.5" role="group" aria-label={t("projectMode.viewSwitch")} data-testid="project-view-switch">
          {([["list", ListChecks, t("lists.list")], ["board", KanbanSquare, t("viewRotator.board")]] as const).map(([segment, Icon, label]) => (
            <Button
              key={segment}
              type="button"
              size="sm"
              variant={mode === segment ? "default" : "ghost"}
              className="h-8 gap-1.5 px-2.5"
              aria-pressed={mode === segment}
              title={label}
              data-segment={segment}
              onClick={() => { if (mode !== segment) void saveView({ viewMode: segment }) }}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">{label}</span>
            </Button>
          ))}
        </div>
        <Select value={sortBy ?? "auto"} onValueChange={value => void saveView({ sortBy: value })}>
          <SelectTrigger className="h-8 w-auto gap-1 text-sm" aria-label={t("listSettings.sortBy")} data-testid="project-view-sort">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {/* List is a sort only here: it groups the project by its lists (ADEV-710). */}
            <SelectItem value={PROJECT_LIST_SORT}>{t("lists.list")}</SelectItem>
            {SORT_BY_OPTIONS.filter(option => !option.requiresPolicy).map(option => (
              <SelectItem key={option.value} value={option.value}>{option.labelKey ? t(option.labelKey) : option.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={view.filterInLists?.startsWith("list:") ? view.filterInLists : "all"}
          onValueChange={value => void saveView({ filterInLists: value === "all" ? null : value })}
        >
          <SelectTrigger className="h-8 w-auto gap-1 text-sm" aria-label={t("projectMode.filterAllLists")} data-testid="project-view-list-filter">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("projectMode.filterAllLists")}</SelectItem>
            {rows.map(row => (
              <SelectItem key={row.id} value={`list:${row.id}`}>{row.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        </div>
        <div className="flex shrink-0 items-center gap-2">
        {canEditSettings && (
          <>
            <Button
              variant="outline"
              size="sm"
              aria-label={t("projectMode.boardSettings")}
              title={t("projectMode.boardSettings")}
              data-testid="project-board-settings"
              onClick={openGear}
            >
              <Settings className="h-4 w-4" aria-hidden="true" />
            </Button>
            <ProjectGroupDialog
              projectId={projectId}
              projectName={loadedProject?.name ?? projectName}
              projectColor={loadedProject?.color ?? DEFAULT_LIST_COLOR}
              project={loadedProject}
              onSaved={changes => updateLoadedProject(projectId, changes)}
              onOpenList={listSettings ? list => { setGroupOpen(false); setSettingsListId(list.id) } : undefined}
              open={groupOpen}
              onOpenChange={setGroupOpen}
            />
          </>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              data-testid="project-board-add-list"
              disabled={candidates.length === 0 && !onCreateListInProject}
            >
              <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
              {t("projectMode.boardAddList")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-80 overflow-y-auto">
            {candidates.map(list => (
              <DropdownMenuItem key={list.id} onSelect={() => addRow(list.id)}>
                {list.name}
              </DropdownMenuItem>
            ))}
            {onCreateListInProject && (
              <DropdownMenuItem data-testid="project-board-new-list" onSelect={() => setNewListName("")}>
                {t("projectMode.boardNewList")}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        </div>
      </div>

      {newListName !== null && onCreateListInProject && (
        <form
          className="border-b theme-border px-4 py-2"
          onSubmit={event => {
            event.preventDefault()
            const name = newListName.trim()
            if (!name) return
            setNewListName(null)
            // The new list is a row once it arrives (ADEV-530): with rows already saved, a list
            // that is not among them stays off the board it was made on.
            createdListRef.current = { name, known: new Set(lists.map(existing => existing.id)) }
            void onCreateListInProject(name, projectId)
          }}
        >
          <Input
            autoFocus
            value={newListName}
            onChange={event => setNewListName(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Escape") setNewListName(null)
            }}
            placeholder={t("projectMode.newListName")}
            aria-label={t("projectMode.boardNewList")}
            data-testid="project-board-new-list-name"
            className="h-8 text-sm"
          />
        </form>
      )}

      {saveFailed && (
        <p role="alert" className="px-4 pt-2 text-xs text-danger">{t("projectMode.boardSaveFailed")}</p>
      )}

      {listGroups && (
        <ProjectListView
          projectId={projectId}
          groups={listGroups}
          tasks={allTasks}
          lists={lists}
          columns={columns}
          isOneColumn={isOneColumn}
          currentUser={currentUser}
          selectedTaskId={selectedTaskId}
          defaultListId={defaultListId}
          newTaskListId={newTaskListId}
          onSetDefaultList={listId => void saveView({ defaultListId: listId })}
          onOpenTask={onOpenTask}
          onUpdateTask={onUpdateTask}
          onCreateTask={onCreateTask}
        />
      )}

      {mode === "board" && (
      <div
        className={`flex-1 min-h-0 overflow-auto p-4 pt-0 ${isOneColumn ? "snap-x snap-mandatory scroll-px-4 overscroll-x-contain" : ""}`}
        data-testid="project-board-scroller"
        data-board-callout-viewport
      >
        {flatGroup ? (
          <div className={`${isOneColumn ? "flex" : "inline-flex min-w-full"} flex-col gap-3`} data-testid="project-board-flat">
            <div className="board-row flex" role="row">
              {columns.map(column => {
                const cell = (flatGroup.columns.find(candidate => candidate.id === column.id)?.taskIds ?? [])
                  .map(id => tasksById.get(id))
                  .filter((task): task is Task => Boolean(task))
                const tasksForColumn = column.kind === "done" ? filterDoneSince(cell, doneSince)
                  : column.kind === "inbox" || column.id === "ready" ? floatAttentionFirst(cell) : cell
                return (
                  <BoardColumn
                    key={column.id}
                    column={column}
                    tasks={tasksForColumn}
                    isOneColumn={isOneColumn}
                    testId={`project-board-cell-flat-${column.id}`}
                    headerTestId={`project-board-cell-header-flat-${column.id}`}
                    bodyClassName="board-column-body h-96 shrink-0 overflow-y-auto scrollbar-hide"
                    bodyTestId={`project-board-cell-body-flat-${column.id}`}
                    doneSince={doneSince}
                    onDoneSinceChange={setDoneSince}
                    onDragOver={(event) => {
                      if (!isListDrag(event)) event.preventDefault()
                    }}
                    onDrop={(event) => {
                      if (isListDrag(event)) return
                      event.preventDefault()
                      event.stopPropagation()
                      moveTask(event.dataTransfer.getData("text/plain"), column)
                    }}
                    quickAdd={{
                      listId: newTaskListId ?? undefined,
                      lists,
                      currentUser,
                      onCreateTask,
                      testId: `project-board-add-flat-${column.id}`,
                    }}
                    renderCard={(task) => (
                      <BoardCard
                        // The chips are core's: every list the viewer can see, the project's first.
                        task={{ ...task, lists: (flatGroup.chips[task.id] ?? []).map(id => listsById.get(id)).filter((list): list is TaskList => Boolean(list)) }}
                        lists={lists}
                        currentUserId={currentUser?.id}
                        currentListId=""
                        isSelected={selectedTaskId === task.id}
                        isDone={column.kind === "done"}
                        onActivate={(taskId, card, modifiers) => onOpenTask?.(taskId, card, modifiers)}
                        selectionScope={{ columnIds: tasksForColumn.map(candidate => candidate.id), visibleIds: allTasks.map(candidate => candidate.id) }}
                        onToggleComplete={() => onUpdateTask({ ...task, completed: !task.completed })}
                        onOpenOptions={
                          isSomeoneElsesTask({ assigneeId: task.assigneeId, currentUserId: currentUser?.id })
                            ? () => setOptionsTaskId(task.id)
                            : undefined
                        }
                      />
                    )}
                  />
                )
              })}
              {snapTail}
            </div>
          </div>
        ) : loaded && lanes.length === 0 ? (
          <div className="flex min-h-28 items-center justify-center rounded-md border border-dashed theme-border px-3 text-center text-sm theme-text-muted">
            {t("projectMode.boardEmpty")}
          </div>
        ) : (
          <div className={`${isOneColumn ? "flex" : "inline-flex min-w-full"} flex-col gap-3`}>
            {lanes.map(lane => (
              <div key={lane.list.id} className="flex flex-col gap-2" data-testid={`project-board-row-${lane.list.id}`}>
                {/* One row per list: a header strip, then the list's own board (ADEV-63). */}
                {!isOneColumn && (
                  <div
                    className="flex items-center justify-between gap-2 rounded-md border theme-border theme-bg-secondary px-2 py-1"
                    style={rowHeaderStyle(lane)}
                    role="rowheader"
                  >
                    {rowLabel(lane)}
                  </div>
                )}
                <div className="board-row flex" role="row">
                {columns.map(column => {
                  const cell = lane.cells[column.id] ?? []
                  // The period filters the cards as well as the count (ADEV-133).
                  // Inbox cards the server escalated come first (lib/task-attention.ts).
                  const tasksForColumn = column.kind === "done" ? filterDoneSince(cell, doneSince)
                    : column.kind === "inbox" || column.id === "ready" ? floatAttentionFirst(cell) : cell
                  return (
                    <BoardColumn
                      key={column.id}
                      column={column}
                      tasks={tasksForColumn}
                      list={lane.list}
                      isOneColumn={isOneColumn}
                      testId={`project-board-cell-${lane.list.id}-${column.id}`}
                      headerTestId={`project-board-cell-header-${lane.list.id}-${column.id}`}
                      /* Fixed height, about 3–4 cards: the cards scroll inside it (ADEV-63). */
                      bodyClassName="board-column-body h-64 shrink-0 overflow-y-auto scrollbar-hide"
                      bodyTestId={`project-board-cell-body-${lane.list.id}-${column.id}`}
                      doneSince={doneSince}
                      onDoneSinceChange={setDoneSince}
                      lead={isOneColumn ? (
                        <div className="mb-2 flex shrink-0 items-start justify-between gap-2 rounded-md border theme-border px-2 py-1" style={rowHeaderStyle(lane)}>
                          {rowLabel(lane)}
                        </div>
                      ) : null}
                      onDragOver={(event) => {
                        if (!isListDrag(event)) event.preventDefault()
                      }}
                      onDrop={(event) => {
                        if (isListDrag(event)) return
                        event.preventDefault()
                        event.stopPropagation()
                        moveTask(event.dataTransfer.getData("text/plain"), column)
                      }}
                      quickAdd={{
                        listId: lane.list.id,
                        lists,
                        currentUser,
                        onCreateTask,
                        testId: `project-board-add-${lane.list.id}-${column.id}`,
                      }}
                      renderCard={(task) => (
                        <BoardCard
                          task={task}
                          lists={lists}
                          currentUserId={currentUser?.id}
                          currentListId={lane.list.id}
                          isSelected={selectedTaskId === task.id}
                          isDone={column.kind === "done"}
                          onActivate={(taskId, card, modifiers) => onOpenTask?.(taskId, card, modifiers)}
                          selectionScope={{ columnIds: tasksForColumn.map(candidate => candidate.id), visibleIds: allTasks.map(candidate => candidate.id) }}
                          onToggleComplete={() => onUpdateTask({ ...task, completed: !task.completed })}
                          onOpenOptions={
                            isSomeoneElsesTask({ assigneeId: task.assigneeId, currentUserId: currentUser?.id })
                              ? () => setOptionsTaskId(task.id)
                              : undefined
                          }
                        />
                      )}
                    />
                  )
                })}
                {snapTail}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      )}

      {optionsTask && (
        <PriorityAssigneePicker
          isOpen
          onClose={() => setOptionsTaskId(null)}
          onSelect={(priority, assignee) => {
            onUpdateTask({
              ...optionsTask,
              priority: priority as Task["priority"],
              assigneeId: assignee?.id ?? null,
              assignee: assignee ?? null,
            })
            setOptionsTaskId(null)
          }}
          selectedPriority={optionsTask.priority}
          selectedAssignee={optionsTask.assignee ?? null}
          assigneeId={optionsTask.assigneeId ?? null}
          unassign={{ task: optionsTask, apply: onUpdateTask }}
          availableUsers={[]}
          taskId={optionsTask.id}
          listIds={(optionsTask.lists || []).map(list => list.id)}
          currentUser={currentUser ?? undefined}
          statusColumns={columns}
          selectedColumnId={getTaskProjectColumnId(optionsTask, columns)}
          onStatusSelect={columnId => {
            const column = columns.find(candidate => candidate.id === columnId)
            if (column) moveTask(optionsTask.id, column)
            setOptionsTaskId(null)
          }}
          completed={Boolean(optionsTask.completed)}
          repeating={optionsTask.repeating !== 'never'}
          onToggleComplete={() => {
            onUpdateTask({ ...optionsTask, completed: !optionsTask.completed })
            setOptionsTaskId(null)
          }}
        />
      )}
      {completion.dialog}
      {listSettings && settingsList && currentUser && (
        <ListSettingsPopover
          key={`project-list-settings-${settingsList.id}`}
          list={settingsList}
          currentUser={currentUser}
          availableUsers={listSettings.availableUsers}
          canEditSettings={listSettings.canEditList(settingsList)}
          open
          onOpenChange={open => { if (!open) setSettingsListId(null) }}
          onLeave={listSettings.onLeave}
          onUpdate={listSettings.onUpdate}
          statuses={columns}
          onStatusesChanged={listSettings.onStatusesChanged}
          onDelete={listId => {
            listSettings.onDelete(listId)
            setSettingsListId(null)
          }}
        >
          <div />
        </ListSettingsPopover>
      )}
    </div>
  )
}
