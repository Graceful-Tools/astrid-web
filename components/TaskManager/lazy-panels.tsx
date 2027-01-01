"use client"

import React from "react"
import dynamic from "next/dynamic"
import { ChevronLeft } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useTranslations } from "@/lib/i18n/client"
import { loadWhenOnline } from "@/lib/load-when-online"

// Every panel here loads through loadWhenOnline: opened offline before its code has loaded, it waits
// for the connection instead of taking the whole page down (ADEV-1601).

/** How to close the panel being loaded. Offline the wait can be long, and on a phone the panel covers the list. */
const ClosePanelContext = React.createContext<(() => void) | undefined>(undefined)

function TaskDetailLoading() {
  const { t } = useTranslations()
  const onClose = React.useContext(ClosePanelContext)
  return (
    <>
      {onClose && (
        // Where TaskHeader draws its own back button
        <Button
          variant="ghost"
          onClick={onClose}
          className="absolute left-3 top-3 h-8 w-8 p-0 theme-text-primary"
          aria-label={t("tasks.detail.backToList")}
        >
          <ChevronLeft className="h-5 w-5" strokeWidth={2.5} />
        </Button>
      )}
      <PanelLoadingFallback />
    </>
  )
}

function PanelLoadingFallback({ modal = false }: { modal?: boolean }) {
  return (
    <div
      aria-busy="true"
      data-lazy-panel-loading
      className={
        modal
          ? "fixed inset-0 z-modal bg-black/50"
          : "flex h-full min-h-24 w-full items-center justify-center"
      }
    >
      <div className="h-5 w-5 animate-spin rounded-full border-2 theme-border border-t-transparent" />
    </div>
  )
}

/**
 * The task options sheet (priority, assignee, status, complete). Every row that is not yours
 * and quick add mount it closed, so a static import put all of it in the first load; it opens
 * only on a tap (ADEV-71: the two-step completion it now carries took the list routes past the
 * initial-JS ceiling). Closed, it draws nothing, so it needs no loading fallback.
 */
export const LazyTaskOptionsSheet = dynamic(
  () => loadWhenOnline(() => import("../task-options-sheet")).then(module => module.TaskOptionsSheet),
  { ssr: false, loading: () => null },
)

/** The same sheet as quick add opens it, for a task that does not exist yet. */
export const LazyPriorityAssigneePicker = dynamic(
  () => loadWhenOnline(() => import("../priority-assignee-picker")).then(module => module.PriorityAssigneePicker),
  { ssr: false, loading: () => null },
)

/**
 * "Complete this task?", drawn only after someone completes another person's task where no sheet
 * opens. Out of the first load, which had reached its ceiling (ADEV-1493).
 */
export const LazyCompletionConfirmation = dynamic(
  () => loadWhenOnline(() => import("../completion-confirmation-dialog")).then(module => module.CompletionConfirmation),
  { ssr: false, loading: () => null },
)

/**
 * What an empty list says (ADEV-952). It draws only when a list has no tasks, so its words and
 * astrid-core's `emptyState` fail-safe stay out of the first load, which is at its ceiling.
 */
export const LazyListEmptyState = dynamic(
  () => loadWhenOnline(() => import("./MainContent/ListEmptyState")).then(module => module.ListEmptyState),
  { loading: () => null },
)

/**
 * The "Filtered" line over the tasks (ADEV-1707). It waits for core's answer anyway, so it and its
 * words stay out of the first load, which is at its ceiling.
 */
export const LazyListFilteredLine = dynamic(
  () => loadWhenOnline(() => import("./MainContent/ListFilteredLine")).then(module => module.ListFilteredLine),
  { ssr: false, loading: () => null },
)

/**
 * The windowed task list. Only a list or board column past the virtualize threshold (150 tasks)
 * draws it, so its windowing library stays out of the first load. The board column loaded it on
 * demand since ADEV-156; the list still imported it, and a react-virtual bump took the list
 * routes past the initial-JS ceiling (ADEV-1082).
 */
export const LazyVirtualizedTaskList = dynamic(
  () => loadWhenOnline(() => import("./MainContent/VirtualizedTaskList")).then(module => module.VirtualizedTaskList),
  { ssr: false, loading: () => null },
)

/**
 * The mascot beside settings. Only settings on a wide screen draws it, so it stays out of the
 * first load, which is at its ceiling (ADEV-1343). The fallback holds the column's place.
 */
export const LazySettingsSecondPane = dynamic(
  () => loadWhenOnline(() => import("./SettingsSecondPane")).then(module => module.SettingsSecondPane),
  { ssr: false, loading: () => <div className="flex-1 min-w-pane-min border-l theme-border" /> },
)

/**
 * The in-app reminders: their scheduler, the service worker's copy of them, and the popover. They
 * draw nothing until a reminder fires and work only in effects, so they load after the view is up
 * (ADEV-1494). A task that arrives first is not missed: the host schedules every task it is given
 * when it mounts.
 */
export const LazyReminderHost = dynamic(
  () => loadWhenOnline(() => import("../reminder-provider")).then(module => module.ReminderHost),
  { ssr: false, loading: () => null },
)

const loadTaskDetail = () => import("../task-detail")
const TaskDetailPanel = dynamic(
  () => loadWhenOnline(loadTaskDetail).then(module => module.TaskDetail),
  { ssr: false, loading: () => <TaskDetailLoading /> },
)
const SettingsPanel = dynamic(
  () => loadWhenOnline(() => import("../Settings/SettingsPanel")),
  { ssr: false, loading: () => <PanelLoadingFallback /> },
)
const SettingsDetailPanel = dynamic(
  () => loadWhenOnline(() => import("../Settings/SettingsDetailPanel")),
  { ssr: false, loading: () => <PanelLoadingFallback /> },
)
const ChatPanel = dynamic(
  () => loadWhenOnline(() => import("../chat/ChatPanel")).then(module => module.ChatPanel),
  { ssr: false, loading: () => <PanelLoadingFallback /> },
)
const PublicListsBrowser = dynamic(
  () => loadWhenOnline(() => import("../public-lists-browser")).then(module => module.PublicListsBrowser),
  { ssr: false, loading: () => <PanelLoadingFallback modal /> },
)
const AddListModal = dynamic(
  () => loadWhenOnline(() => import("../add-list-modal")).then(module => module.AddListModal),
  { ssr: false, loading: () => <PanelLoadingFallback modal /> },
)
const ImagePicker = dynamic(
  () => loadWhenOnline(() => import("../image-picker")).then(module => module.ImagePicker),
  { ssr: false, loading: () => <PanelLoadingFallback /> },
)
const OwnerLeaveDialog = dynamic(
  () => loadWhenOnline(() => import("../owner-leave-dialog")).then(module => module.OwnerLeaveDialog),
  { ssr: false, loading: () => <PanelLoadingFallback modal /> },
)
const KeyboardShortcutsMenu = dynamic(
  () => loadWhenOnline(() => import("../keyboard-shortcuts-menu")).then(module => module.KeyboardShortcutsMenu),
  { ssr: false, loading: () => <PanelLoadingFallback modal /> },
)
const CommandPaletteDialog = dynamic(
  () => loadWhenOnline(() => import("../command-palette-dialog")).then(module => module.CommandPaletteDialog),
  { ssr: false, loading: () => <PanelLoadingFallback modal /> },
)
const ProjectStatusBoard = dynamic(
  () => loadWhenOnline(() => import("../project-status-board")).then(module => module.ProjectStatusBoard),
  { ssr: false, loading: () => <PanelLoadingFallback /> },
)
// The multi-list project board (AWTD-1660): only people with Project Mode open it.
const ProjectBoardHost = dynamic(
  () => loadWhenOnline(() => import("../projects/ProjectBoardHost")).then(module => module.ProjectBoardHost),
  { ssr: false, loading: () => <PanelLoadingFallback /> },
)
const ListSettingsHost = dynamic(
  () => loadWhenOnline(() => import("./MainContent/ListSettingsHost")).then(module => module.ListSettingsHost),
  { ssr: false, loading: () => null },
)

/**
 * Start fetching task detail now. A row calls it on pointer-down or hover, so a tap that beats the
 * idle preload below finds the chunk already on its way instead of starting the fetch at the click
 * (ADEV-1209: first open took 1.2 s on a phone, 2.2 s on a tablet). Safe to call repeatedly.
 */
export function preloadTaskDetail() {
  void loadTaskDetail().catch(() => {})
}

/**
 * Load task detail once the app is idle, not on the first tap. Otherwise a user
 * who goes offline before opening any task cannot open one at all: the chunk is
 * fetched on demand and the service worker only caches what was fetched
 * (AWTD-1405).
 */
export function usePreloadTaskDetail() {
  React.useEffect(() => {
    if (typeof window.requestIdleCallback === "function") {
      // A timeout, because a busy first load may never be idle before the first tap (ADEV-1209).
      const id = window.requestIdleCallback(preloadTaskDetail, { timeout: 1500 })
      return () => window.cancelIdleCallback(id)
    }
    const id = window.setTimeout(preloadTaskDetail, 2000)
    return () => window.clearTimeout(id)
  }, [])
}

export function LazyTaskDetail(props: React.ComponentProps<typeof TaskDetailPanel>) {
  return (
    <ClosePanelContext.Provider value={props.onClose}>
      <TaskDetailPanel {...props} />
    </ClosePanelContext.Provider>
  )
}

export function LazySettingsPanel(props: React.ComponentProps<typeof SettingsPanel>) {
  return <SettingsPanel {...props} />
}

export function LazySettingsDetailPanel(props: React.ComponentProps<typeof SettingsDetailPanel>) {
  return <SettingsDetailPanel {...props} />
}

export function LazyChatPanel(props: React.ComponentProps<typeof ChatPanel>) {
  return <ChatPanel {...props} />
}

export function LazyPublicListsBrowser(props: React.ComponentProps<typeof PublicListsBrowser>) {
  return <PublicListsBrowser {...props} />
}

export function LazyAddListModal(props: React.ComponentProps<typeof AddListModal>) {
  return <AddListModal {...props} />
}

export function LazyImagePicker(props: React.ComponentProps<typeof ImagePicker>) {
  return <ImagePicker {...props} />
}

export function LazyOwnerLeaveDialog(props: React.ComponentProps<typeof OwnerLeaveDialog>) {
  return <OwnerLeaveDialog {...props} />
}

export function LazyKeyboardShortcutsMenu(props: React.ComponentProps<typeof KeyboardShortcutsMenu>) {
  return <KeyboardShortcutsMenu {...props} />
}

export function LazyCommandPaletteDialog(props: React.ComponentProps<typeof CommandPaletteDialog>) {
  return <CommandPaletteDialog {...props} />
}

export function LazyProjectStatusBoard(props: React.ComponentProps<typeof ProjectStatusBoard>) {
  return <ProjectStatusBoard {...props} />
}

export function LazyProjectBoardHost(props: React.ComponentProps<typeof ProjectBoardHost>) {
  return <ProjectBoardHost {...props} />
}

export function LazyListSettingsHost(props: React.ComponentProps<typeof ListSettingsHost>) {
  return <ListSettingsHost {...props} />
}

/**
 * The board card's details callout. It shows only on a multi-column board with a task open, so
 * a static import put its placement and column-follow code in every list route's first load
 * (ADEV-177). The details inside it have their own loading fallback.
 */
export const LazyBoardTaskCallout = dynamic(
  () => loadWhenOnline(() => import("./BoardTaskCallout")).then(module => module.BoardTaskCallout),
  { ssr: false, loading: () => null },
)
