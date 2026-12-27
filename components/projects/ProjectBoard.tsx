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
 * Each row is one screen tall and is the list's own board under the list's name (ADEV-1270), as the
 * Mac app draws it: wide, `BoardScroller` is the list board's scroller, so column widths, sideways
 * snapping and paging are the same code, and the page scrolls up and down one list at a time. On a
 * phone a row is a snap carousel of scroller-wide columns, each naming its row's list (ADEV-4).
 *
 * Rows are chosen per person and saved on the server
 * (`useProjectBoardRows`): drag a list from the sidebar onto the board, or use
 * Add list, and × on a row header removes it. Loaded lazily from
 * components/TaskManager/lazy-panels.tsx, so none of this is first-load JS.
 */
import React from "react"
import { X } from "lucide-react"
import { ProjectListView, DefaultListMark } from "@/components/projects/ProjectListView"
import { ProjectSortAndFiltersPopover } from "@/components/projects/ProjectSortAndFiltersPopover"
import { ListSettingsButton, ListSortFiltersButton, ListViewToggle, ProjectHeaderSidebarToggle } from "@/components/TaskManager/MainContent/ListHeaderActions"
import { useQuickAddListPicker } from "@/hooks/use-quick-add-list-picker"
import { setProjectHeaderActions } from "@/hooks/use-project-header-actions"
import { inListsFilterListId } from "@/lib/in-lists-filter"
import {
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
import { BoardScroller } from "@/components/board-scroller"
import { isIPadDevice } from "@/lib/layout-detection"
import { useDoneSince } from "@/hooks/use-done-since"
import { useFirstLoad } from "@/hooks/use-first-load"
import { FirstLoadGate } from "@/components/TaskManager/FirstLoadGate"
import { filterDoneSince } from "@/lib/board-done-since"
import { applyBoardLiveFilters, type BoardLiveFilters } from "@/lib/board-live-filters"
import type { CreateTaskOptions } from "@/hooks/task-manager/create-task-options"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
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
import { TaskOptionsSheet } from "@/components/task-options-sheet"
import { taskOptionsSheetOpens } from "@/lib/task-options-sheet"
import { useCompletionConfirmation } from "@/components/completion-confirmation"
import { useTranslations } from "@/lib/i18n/client"
import { useProjectCustomStates } from "@/hooks/useProjectCustomStates"
import { useProjectBoardRows } from "@/hooks/use-project-board-rows"
import {
  applyProjectColumnTo,
  getProjectBoardColumns,
  type ProjectBoardColumn,
} from "@/lib/project-status"
import {
  addBoardRow,
  buildSwimlanes,
  PROJECT_BOARD_LIST_DRAG_TYPE,
  readDraggedListId,
  removeBoardRow,
  resolveBoardRows,
} from "@/lib/project-board-rows"
import type { ClickModifiers } from "@/lib/selection"
import { useCarriedColumnMove } from "@/hooks/task-manager/useCarriedColumnMove"
import type { Task, TaskList, User } from "@/types/task"
import { ProjectEmptyState } from "./ProjectEmptyState"

export interface ProjectBoardProps {
  projectId: string
  projectName: string
  /** Owner or project admin: the board offers Project settings (ADEV-54). */
  canEditSettings?: boolean
  lists: TaskList[]
  allTasks: Task[]
  currentUser?: User | null
  onUpdateTask: (task: Task) => void
  /** Copies a public task into the viewer's own list, as the list board's copy button does (ADEV-948). */
  onCopyTask?: (taskId: string, targetListId?: string, includeComments?: boolean) => Promise<void>
  onCreateTask: (title: string, options?: CreateTaskOptions) => Promise<string | null>
  /** Opens a card's details as a list row does, anchored to the card (AITD-679). */
  onOpenTask?: (taskId: string, anchor?: HTMLElement, modifiers?: ClickModifiers) => void
  /** The task whose details are open, so its card reads as selected. */
  selectedTaskId?: string | null
  /** Phone width: the columns become a snap carousel, one at a time (ADEV-4). */
  isOneColumn?: boolean
  /** The top header is showing and carries the funnel and gear for this project (ADEV-905). */
  headerHasControls?: boolean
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

// On a phone each row scrolls sideways on its own and the board scrolls only up and down,
// so a swipe moves along one axis and never drifts on the other (ADEV-924).
const ONE_COLUMN_ROW_SCROLL = "snap-x snap-mandatory overflow-x-auto overflow-y-hidden overscroll-x-contain"

/** One row of columns. Wide, it is the list board's own scroller, so both boards fit and snap alike (ADEV-1270). */
function BoardLane({ isOneColumn, phoneClassName, children }: { isOneColumn: boolean; phoneClassName: string; children: React.ReactNode }) {
  if (!isOneColumn) return <BoardScroller underTitle>{children}</BoardScroller>
  return (
    <div className={`board-row flex ${phoneClassName} ${ONE_COLUMN_ROW_SCROLL}`} role="row">
      {children}
      {/* Overflow from a row inside the scroller does not count the scroller's end padding, so without
          this the last column stops a padding short of its snap point. The row's gap plus this
          quarter-rem is the scroller's 1rem padding. */}
      <div className="w-1 shrink-0" aria-hidden="true" />
    </div>
  )
}

export function ProjectBoard({
  projectId,
  projectName,
  canEditSettings = false,
  lists,
  allTasks,
  currentUser,
  onUpdateTask,
  onCopyTask,
  onCreateTask,
  onOpenTask,
  selectedTaskId = null,
  isOneColumn = false,
  headerHasControls = false,
  liveFilters,
  listSettings,
}: ProjectBoardProps) {
  const { t } = useTranslations()
  const [doneSince, setDoneSince] = useDoneSince(currentUser?.id, projectId)
  const customStates = useProjectCustomStates(projectId)
  const columns = React.useMemo(() => getProjectBoardColumns(customStates), [customStates])
  const { listIds, view = NO_SAVED_VIEW, loaded, saveFailed, save, saveView } = useProjectBoardRows(projectId)
  const [groupOpen, setGroupOpen] = React.useState(false)
  const [listPickerOpen, setListPickerOpen] = React.useState(false)
  const [sortFiltersOpen, setSortFiltersOpen] = React.useState(false)
  const [settingsListId, setSettingsListId] = React.useState<string | null>(null)
  // The same fields as Settings → Projects: the colour comes from the loaded project.
  const loadedProject = useLoadedProjects().find(project => project.id === projectId)
  const [isListDragOver, setIsListDragOver] = React.useState(false)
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
  // The view's own "in lists" pick: one of the project's lists, or none (spec rule 4).
  const projectListFilter = inListsFilterListId(view.filterInLists) ? view.filterInLists ?? null : null
  const defaultListId = view.defaultListId ?? answer?.defaultListId ?? rows[0]?.id ?? null
  // The quick-add sheet's List row and the list a new task joins (ADEV-930, iOS ADEV-927).
  const { listId: newTaskListId, listPicker } = useQuickAddListPicker({
    projectId,
    lists,
    savedListIds: listIds,
    rowIds,
    filterInLists: filters?.inLists,
    viewDefaultListId: view.defaultListId,
    defaultListId,
  })
  const tasksById = React.useMemo(() => new Map(allTasks.map(task => [task.id, task])), [allTasks])
  const listsById = React.useMemo(() => new Map(lists.map(list => [list.id, list])), [lists])
  // Sorted by List the board is the lane board; any other sort is one board for the project.
  const flatGroup = mode === "board" && sortBy !== PROJECT_LIST_SORT && answer && !answer.grouped ? answer.groups[0] : undefined
  // With no cards and nothing loaded, the columns would each say they are empty (ADEV-1332).
  const hasCards = flatGroup
    ? flatGroup.columns.some(column => column.taskIds.length > 0)
    : lanes.some(lane => columns.some(column => lane.cells[column.id]?.length))
  const awaitingLoad = useFirstLoad().phase !== "ready" && !hasCards
  // The list view draws before core can answer, and where it never does (ADEV-822): it was blank.
  const listGroups = React.useMemo(
    () => (mode !== "list" ? null : answer?.groups ?? projectViewFallback(rowIds, lists, viewTasks)),
    [mode, answer, rowIds, lists, viewTasks],
  )

  // One list on the board: the gear is that list's settings. Several: the group dialog (ADEV-477).
  const settingsList = settingsListId ? lists.find(list => list.id === settingsListId) : undefined
  // A list's owner or admin gets the gear without being the project's admin: it opens their list's
  // settings, or a picker of the lists they run (ADEV-1185).
  const manageableRows = listSettings ? rows.filter(row => listSettings.canEditList(row)) : []
  const hasGear = canEditSettings || manageableRows.length > 0
  const openGear = () => {
    if (!canEditSettings) {
      if (manageableRows.length === 1) setSettingsListId(manageableRows[0].id)
      else setListPickerOpen(true)
    } else if (listSettings && rows.length === 1) setSettingsListId(rows[0].id)
    else setGroupOpen(true)
  }

  // The top header's funnel and gear act on this project, not on the list left selected beneath it (ADEV-905).
  React.useEffect(() => {
    if (!headerHasControls) return
    setProjectHeaderActions({
      openSortFilters: () => setSortFiltersOpen(true),
      openSettings: hasGear ? openGear : undefined,
      filtersOn: Boolean(projectListFilter),
      viewMode: mode,
      onViewModeChange: segment => { if (mode !== segment) void saveView({ viewMode: segment }) },
    })
    return () => setProjectHeaderActions(null)
    // openGear closes over rows/listSettings, so the latest one is re-registered on every render.
  })

  const addRow = (listId: string) => {
    if (!lists.some(list => list.id === listId)) return
    void save(addBoardRow(rowIds, listId))
  }
  const removeRow = (listId: string) => void save(removeBoardRow(rowIds, listId))

  // A drop on Done asks first when the task is someone else's, and nothing
  // moves until the answer (ADEV-71). The sheet's Done does not (ADEV-977).
  const completion = useCompletionConfirmation(currentUser?.id)
  const carriedMove = useCarriedColumnMove({ tasks: allTasks, lists, currentUser })
  const moveTask = (taskId: string, column: ProjectBoardColumn, { fromSheet = false } = {}) => {
    const task = allTasks.find(candidate => candidate.id === taskId)
    // Dragging one of several selected cards carries the rest (ADEV-705).
    if (task && carriedMove(taskId, column, picked => applyProjectColumnTo(picked, column.id, columns, lists, onUpdateTask))) return
    if (!task) return
    const apply = () => applyProjectColumnTo(task, column.id, columns, lists, onUpdateTask)
    if (fromSheet) apply()
    else completion.requestColumnMove(task, column, apply)
  }

  const optionsTask = optionsTaskId ? allTasks.find(candidate => candidate.id === optionsTaskId) : undefined

  const isListDrag = (event: React.DragEvent) => Array.from(event.dataTransfer.types).includes(PROJECT_BOARD_LIST_DRAG_TYPE)

  const rowLabel = (lane: (typeof lanes)[number]) => {
    return (
      <>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {lane.list.imageUrl && (
            <img src={lane.list.imageUrl} alt="" className="h-6 w-6 shrink-0 rounded object-cover" />
          )}
          <div className="min-w-0 break-words text-sm font-semibold leading-tight">{lane.list.name}</div>
        </div>
        <DefaultListMark
          name={lane.list.name}
          isDefault={defaultListId === lane.list.id}
          onSelect={() => void saveView({ defaultListId: lane.list.id })}
        />
        <Button
          variant="ghost"
          size="sm"
          className="h-6 w-6 shrink-0 p-0 theme-text-muted"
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

  return (
    <div
      className={`flex h-full min-w-0 flex-1 flex-col theme-bg-primary ${isListDragOver ? "ring-2 ring-inset ring-brand" : ""}`}
      data-testid="project-board"
      // The list view's iPad margin (MainContent), so a list's board is as wide here as on its own.
      style={{ marginRight: !isOneColumn && isIPadDevice() ? "16px" : undefined }}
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
      {/* With the top header showing, it carries every control and this row would be empty (ADEV-911). */}
      {!headerHasControls && (
      <div className="border-b theme-border px-4 pt-3 pb-3">
      {/* The project's header is the list header's card, with the project's name (ADEV-1231). */}
      <div className="desktop-list-header-row desktop-list-header-card flex items-center justify-start">
        {/* Reopens a hidden sidebar; the drawer's header has its own hamburger (ADEV-904). */}
        <ProjectHeaderSidebarToggle />
        <div className="desktop-list-header-text flex-1 min-w-0">
          <h1 className="desktop-list-title tracking-tight theme-text-primary truncate">{loadedProject?.name ?? projectName}</h1>
        </div>
        {/* The list header's own controls (ADEV-832): its List/Board toggle, its funnel, its gear. */}
        <div className="flex shrink-0 items-center gap-2" data-testid="project-view-controls">
          <ListViewToggle
            hasProjectBoard
            taskViewMode={mode}
            onTaskViewModeChange={segment => { if (mode !== segment) void saveView({ viewMode: segment }) }}
            isSearching={false}
          />
          <ListSortFiltersButton filtersOn={Boolean(projectListFilter)} onOpen={() => setSortFiltersOpen(true)} />
          {hasGear && (
            <ListSettingsButton
              label={t("projectMode.boardSettings")}
              testId="project-board-settings"
              onOpen={openGear}
            />
          )}
        </div>
      </div>
      </div>
      )}
      {!canEditSettings && manageableRows.length > 1 && (
        <Dialog open={listPickerOpen} onOpenChange={setListPickerOpen}>
          <DialogContent data-testid="project-list-picker">
            <DialogHeader>
              <DialogTitle>{t("projectMode.boardSettings")}</DialogTitle>
            </DialogHeader>
            <div className="flex flex-col gap-1">
              {manageableRows.map(row => (
                <Button
                  key={row.id}
                  type="button"
                  variant="ghost"
                  className="justify-start"
                  onClick={() => { setListPickerOpen(false); setSettingsListId(row.id) }}
                >
                  {row.name}
                </Button>
              ))}
            </div>
          </DialogContent>
        </Dialog>
      )}
      {canEditSettings && (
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
          listPicker={listPicker}
          onSetDefaultList={listId => void saveView({ defaultListId: listId })}
          onOpenTask={onOpenTask}
          onUpdateTask={onUpdateTask}
          onCopyTask={onCopyTask}
          onCreateTask={onCreateTask}
        />
      )}

      {mode === "board" && (
      <div
        // Up and down only: each list's columns scroll sideways in their own board beneath its name (ADEV-924, ADEV-1270).
        className={`flex-1 min-h-0 snap-y snap-mandatory overflow-y-auto overflow-x-hidden overscroll-contain ${isOneColumn ? "p-4 pt-0" : "scrollbar-hide"}`}
        data-testid="project-board-scroller"
        data-board-callout-viewport
      >
        {awaitingLoad ? (
          // The empty state has its own margin, so a phone's scroller gives back its padding (ADEV-1347).
          <div className={`flex h-full items-center justify-center ${isOneColumn ? "-mx-4" : ""}`}>
            <FirstLoadGate />
          </div>
        ) : flatGroup ? (
          <div className={`flex flex-col ${isOneColumn ? "gap-3" : "h-full"}`} data-testid="project-board-flat">
            <BoardLane isOneColumn={isOneColumn} phoneClassName="">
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
                    bodyClassName={isOneColumn ? "board-column-body h-96 shrink-0 overflow-y-auto scrollbar-hide" : undefined}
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
                      listPicker,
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
                        isMobile={isOneColumn}
                        onCopyPublic={() => onCopyTask?.(task.id)}
                        onActivate={(taskId, card, modifiers) => onOpenTask?.(taskId, card, modifiers)}
                        selectionScope={{ columnIds: tasksForColumn.map(candidate => candidate.id), visibleIds: allTasks.map(candidate => candidate.id) }}
                        onToggleComplete={() => onUpdateTask({ ...task, completed: !task.completed })}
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
            </BoardLane>
          </div>
        ) : loaded && lanes.length === 0 ? (
          // The words and the art are core's `emptyState` rule, the list's own (ADEV-952); the hint stays beneath.
          <div className={isOneColumn ? "-mx-4" : undefined} data-testid="project-board-empty">
            <ProjectEmptyState listCount={0}>
              <p className="px-3 text-center text-sm theme-text-muted">{t("projectMode.boardEmpty")}</p>
            </ProjectEmptyState>
          </div>
        ) : (
          <div className={`flex h-full flex-col ${isOneColumn ? "gap-3" : ""}`}>
            {lanes.map(lane => (
              // Each row is one screen tall, its name included, and snaps whole (ADEV-922, ADEV-1270).
              <div key={lane.list.id} className={`flex h-full shrink-0 snap-start flex-col ${isOneColumn ? "" : "min-h-96"}`} data-testid={`project-board-row-${lane.list.id}`}>
                {/* Wide: the phone's layout. The list's name is a thin header above its board, not a column beside it (ADEV-1006). */}
                {!isOneColumn && (
                  <div
                    className="mx-4 flex shrink-0 items-center justify-between gap-2 rounded-md border theme-border theme-bg-secondary px-2 py-1"
                    data-testid={`project-board-row-header-${lane.list.id}`}
                  >
                    {rowLabel(lane)}
                  </div>
                )}
                <BoardLane isOneColumn={isOneColumn} phoneClassName="min-h-0 flex-1">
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
                      bodyTestId={`project-board-cell-body-${lane.list.id}-${column.id}`}
                      doneSince={doneSince}
                      onDoneSinceChange={setDoneSince}
                      lead={isOneColumn ? (
                        <div className="mb-2 flex shrink-0 items-start justify-between gap-2 rounded-md border theme-border theme-bg-secondary px-2 py-1">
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
                          isMobile={isOneColumn}
                          onCopyPublic={() => onCopyTask?.(task.id)}
                          onActivate={(taskId, card, modifiers) => onOpenTask?.(taskId, card, modifiers)}
                          selectionScope={{ columnIds: tasksForColumn.map(candidate => candidate.id), visibleIds: allTasks.map(candidate => candidate.id) }}
                          onToggleComplete={() => onUpdateTask({ ...task, completed: !task.completed })}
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
                </BoardLane>
              </div>
            ))}
          </div>
        )}
      </div>
      )}

      {optionsTask && (
        <TaskOptionsSheet
          task={optionsTask}
          isOpen
          onClose={() => setOptionsTaskId(null)}
          currentUser={currentUser ?? undefined}
          boardColumns={columns}
          onUpdateTask={onUpdateTask}
          onMoveToColumn={columnId => {
            const column = columns.find(candidate => candidate.id === columnId)
            if (column) moveTask(optionsTask.id, column, { fromSheet: true })
          }}
          onToggleComplete={() => onUpdateTask({ ...optionsTask, completed: !optionsTask.completed })}
        />
      )}
      {completion.dialog}
      {sortFiltersOpen && (
        <ProjectSortAndFiltersPopover
          open
          onOpenChange={setSortFiltersOpen}
          sortBy={sortBy ?? "auto"}
          onSortByChange={value => void saveView({ sortBy: value })}
          filterInLists={projectListFilter}
          onFilterInListsChange={value => void saveView({ filterInLists: value })}
          projectLists={rows}
        />
      )}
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
          lists={lists}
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
