"use client"

/**
 * The desktop list header's controls, and the rule about who may see them.
 *
 * Extracted from MainContent when Sort & Filters gained its own button
 * (task aa4e7eb0) and the file went past its size budget. The oversized-files
 * ratchet asks for the next piece to come out rather than the number to go up,
 * and this is a real seam: self-contained controls with one visibility rule.
 *
 * **Two buttons, because they are two different things.** The funnel is YOUR
 * view of this list — sort and filters are per-user now — and the gear is the
 * list itself, which is shared with everyone who can see it. They used to be
 * one gear opening a modal whose first tab was personal and whose other tabs
 * were not, which is precisely what made people think a filter was theirs when
 * it was not.
 *
 * **Where they sit (AWTD-1167, AWTD-1168), as on Mac:** the gear and the
 * icon-only List/Board toggle beside the list's name; the funnel on its own
 * slim row below "Add a task...", just above the line over the tasks — on the
 * board view too, which used to hide the whole header and with it every way
 * to sort, filter or switch back to the list.
 */

import { Button } from "@/components/ui/button"
import { Copy, Filter, KanbanSquare, ListChecks, Maximize2, MessageCircle, Minimize2, Settings } from "lucide-react"
import { canUserManageList } from "@/lib/list-permissions"
import { useTranslations } from "@/lib/i18n/client"
import { surfaceHeaderControls, type SurfaceHeaderControl } from "@/lib/surface-header"
import { nextHeaderSegment, type HeaderToggleSegment } from "@/lib/header-view-toggle"
import { TaskViewToggle } from "../Header/TaskViewToggle"
import { SidebarToggleButton } from "../Sidebar/SidebarToggleButton"
import { useSidebarCollapsed } from "@/hooks/task-manager/useSidebarCollapsed"
import { useChatPaneCollapsed, setChatPaneCollapsed } from "@/hooks/task-manager/useChatPaneCollapsed"
import { useBoardFullScreen } from "@/hooks/task-manager/useBoardFullScreen"

export interface ListControlsVisibility {
  /** The list being viewed, for the public-list visibility rule below. */
  list: { privacy?: string } | null | undefined
  currentUserId?: string | null
  /** Browsing someone else's featured list — read-only, so neither control applies. */
  isViewingFromFeatured?: boolean
}

/**
 * Featured browsing is read-only whoever you are; a public list you do not
 * administer offers neither control to a passer-by.
 */
export function canUseListControls({ list, currentUserId, isViewingFromFeatured }: ListControlsVisibility): boolean {
  if (isViewingFromFeatured) return false
  const isPublicList = list?.privacy === "PUBLIC"
  const isUserOwnerOrAdmin = !!currentUserId && canUserManageList({ id: currentUserId }, list as never)
  return !(isPublicList && !isUserOwnerOrAdmin)
}

// stopPropagation on the handlers: the header row is itself clickable, and
// without it opening a panel also triggers the row.
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()
const iconButton = "theme-text-muted hover:theme-text-primary header-control p-0"

/**
 * The list's own settings — shared with everyone who can see the list. A project's header uses the
 * same gear with its own label (ADEV-832).
 */
export function ListSettingsButton({ onOpen, label, testId, ...visibility }: ListControlsVisibility & { onOpen: () => void; label?: string; testId?: string }) {
  const { t } = useTranslations()
  if (!canUseListControls(visibility)) return null
  const name = label ?? t('listSettings.adminSettings')
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={(e) => {
        stop(e)
        onOpen()
      }}
      onMouseDown={stop}
      className={iconButton}
      data-settings-button="true"
      data-testid={testId}
      aria-label={name}
      title={name}
    >
      <Settings className="w-4 h-4" />
    </Button>
  )
}

/**
 * A named list's one header control (core's `surfaceHeader`, ADEV-997): the gear, which turns into
 * the funnel while filters hide tasks and then opens Sort & Filters instead of List Settings.
 */
export function ListHeaderGear({ filtersOn, onOpenSettings, onOpenSortFilters, ...visibility }: ListControlsVisibility & { filtersOn: boolean; onOpenSettings: () => void; onOpenSortFilters: () => void }) {
  return filtersOn
    ? <ListSortFiltersButton filtersOn {...visibility} onOpen={onOpenSortFilters} />
    : <ListSettingsButton {...visibility} onOpen={onOpenSettings} />
}

/**
 * This viewer's Sort & Filters, as a header button beside the gear (AWTD-1356).
 *
 * Jon, 2026-10-26: *"We are moving it to the header"* — at every width, so the
 * control is in one place rather than two. It previously straddled the divider
 * line below "Add a task...", absolutely positioned and aligned to the task
 * checkbox (AWTD-1204), and below 3 columns it did not exist at all: you
 * reached sort and filters through List Settings (AWTD-1175). Both of those are
 * gone, which is why `lib/list-view-controls.ts` is gone with them — there is
 * no longer a rule about where this lives.
 *
 * Still a separate control from the gear, and that seam has not moved: sort and
 * filters are PER-USER state (lib/list-view-preferences.ts), while List Settings
 * changes the list for everyone who can see it (task aa4e7eb0).
 *
 * System lists pass no visibility (always shown).
 */
export function ListSortFiltersButton({ onOpen, filtersOn = false, ...visibility }: Partial<ListControlsVisibility> & { onOpen: () => void; filtersOn?: boolean }) {
  const { t } = useTranslations()
  if (visibility.list !== undefined && !canUseListControls(visibility as ListControlsVisibility)) return null
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={(e) => {
        stop(e)
        onOpen()
      }}
      onMouseDown={stop}
      className={`${iconButton} relative`}
      data-sort-filters-button="true"
      data-testid="list-sort-filters-button"
      aria-label={t('listSettings.sortAndFilters')}
      title={t('listSettings.sortAndFilters')}
    >
      <Filter className="w-4 h-4" />
      {filtersOn && (
        <span
          className="absolute right-1 top-1 h-2 w-2 rounded-full bg-brand"
          data-testid="list-sort-filters-on"
          role="status"
          aria-label={t('listSettings.filtersOn')}
        />
      )}
    </Button>
  )
}

/**
 * The hamburger that reopens a collapsed desktop sidebar (ADEV-487). The rail is
 * zero-width, so it leads the list header row and the picture and title shift
 * right to make room, not down (ADEV-965; ADEV-847 had given it its own line).
 * Rendered inside each `.desktop-list-header-row`, ahead of the picture.
 */
export function ListHeaderSidebarToggle() {
  const [collapsed, toggle] = useSidebarCollapsed()
  if (!collapsed) return null
  return (
    <div className="list-header-sidebar-toggle" data-testid="list-header-sidebar-toggle">
      <SidebarToggleButton collapsed onToggle={toggle} />
    </div>
  )
}

/**
 * The same hamburger for a project's view (ADEV-904). A project renders ProjectBoard, not
 * MainContent, so it never had the line above; hiding the sidebar on a project left no way to
 * open it again. Here it leads the project's control row, which has no row columns to keep.
 */
export function ProjectHeaderSidebarToggle() {
  const [collapsed, toggle] = useSidebarCollapsed()
  if (!collapsed) return null
  return (
    <div className="mr-auto flex shrink-0 items-center" data-testid="project-header-sidebar-toggle">
      <SidebarToggleButton collapsed onToggle={toggle} />
    </div>
  )
}

const SEGMENT_ICON = { list: ListChecks, messages: MessageCircle, board: KanbanSquare } as const
const SEGMENT_SHOW_KEY = { list: 'viewRotator.showList', messages: 'viewRotator.showMessages', board: 'viewRotator.showBoard' } as const

/** The closed messages pane's icon, last in the header row so it sits at the right edge, as on the iPad (ADEV-1160). */
function ShowMessagesButton() {
  const { t } = useTranslations()
  return (
    <Button type="button" size="sm" variant="ghost" className={iconButton} data-testid="header-show-messages"
      aria-label={t('navigation.showMessages')} title={t('navigation.showMessages')}
      onClick={(e) => { stop(e); setChatPaneCollapsed(false) }} onMouseDown={stop}>
      <MessageCircle className="w-4 h-4" aria-hidden="true" />
    </Button>
  )
}

export interface ListHeaderControlsProps {
  surface: 'list' | 'systemList'
  /** Who is looking, for core's read-only rule. */
  access: { canManage: boolean; member?: boolean; public?: boolean; featured?: boolean }
  hasBoard: boolean
  /** The list's board is the view now. */
  boardMode: boolean
  /** A search hides the view switch and full screen, as the picker it replaces did. */
  isSearching: boolean
  onViewModeChange?: (mode: 'list' | 'board') => void
  /** Props the gear and funnel need, for the list being viewed. */
  list?: ListControlsVisibility['list']
  currentUserId?: string | null
  filtersOn: boolean
  onCopy: () => void
  onOpenSettings: () => void
  onOpenSortFilters: () => void
}

/**
 * The desktop list header's controls after the title, drawn by id from core's `surfaceHeader`
 * (ADEV-952, ADEV-997, ADEV-1009): `copy`, `viewSwitch` (the one rotator, list → messages → board),
 * `fullScreen`, `funnel` and `gear`. Which of them show, and in what order, is core's answer; the
 * `sidebarToggle` and `title` it also names are the header row's own. A project's header is a
 * separate mount (ProjectBoard) and is not drawn here.
 */
export function ListHeaderControls(props: ListHeaderControlsProps) {
  const { t } = useTranslations()
  const [chatPaneHidden] = useChatPaneCollapsed()
  const [fullScreen, toggleFullScreen] = useBoardFullScreen()
  const { surface, access, hasBoard, boardMode, isSearching, onViewModeChange } = props
  const controls = surfaceHeaderControls({
    surface,
    view: boardMode ? 'board' : 'list',
    width: 'regular',
    canManage: access.canManage,
    member: access.member,
    public: access.public,
    featured: access.featured,
    chatPaneHidden,
    hasBoard,
  }).filter(control => !isSearching || (control.id !== 'viewSwitch' && control.id !== 'fullScreen'))
    // Messages are not a view (ADEV-1160): core still offers the switch while the pane is hidden,
    // but the rotator only steps between list and board, so with no board it has nothing to switch.
    .filter(control => control.id !== 'viewSwitch' || hasBoard)
  const visibility = { list: props.list, currentUserId: props.currentUserId, isViewingFromFeatured: access.featured }

  const draw = (control: SurfaceHeaderControl) => {
    switch (control.id) {
      case 'copy':
        return (
          <Button key="copy" variant="ghost" size="sm" onClick={(e) => { stop(e); props.onCopy() }} onMouseDown={stop} className={iconButton}
            data-testid="list-header-copy" aria-label={t('lists.copyList')} title={t('lists.copyList')}>
            <Copy className="w-4 h-4" />
          </Button>
        )
      case 'viewSwitch': {
        // List and board. The hidden messages pane has its own icon at the right edge (ADEV-1160).
        const segments: HeaderToggleSegment[] = ['list', 'board']
        const current: HeaderToggleSegment = boardMode ? 'board' : 'list'
        const next = nextHeaderSegment(segments, current)
        const Icon = SEGMENT_ICON[next]
        return (
          <Button key="viewSwitch" type="button" size="sm" variant="ghost" className={iconButton} data-testid="header-view-rotator"
            data-current={current} data-next={next} aria-label={t(SEGMENT_SHOW_KEY[next])} title={t(SEGMENT_SHOW_KEY[next])}
            onClick={(e) => {
              stop(e)
              if (next !== 'messages') onViewModeChange?.(next)
            }} onMouseDown={stop}>
            <Icon className="w-4 h-4" aria-hidden="true" />
          </Button>
        )
      }
      case 'fullScreen': {
        const label = fullScreen ? t('navigation.exitFullScreen') : t('navigation.fullScreen')
        const Icon = fullScreen ? Minimize2 : Maximize2
        return (
          <Button key="fullScreen" type="button" size="sm" variant="ghost" className={iconButton} data-testid="list-header-full-screen"
            aria-label={label} title={label} aria-pressed={fullScreen} onClick={(e) => { stop(e); toggleFullScreen() }} onMouseDown={stop}>
            <Icon className="w-4 h-4" aria-hidden="true" />
          </Button>
        )
      }
      case 'funnel':
        return <ListSortFiltersButton key="funnel" filtersOn={props.filtersOn} onOpen={props.onOpenSortFilters} />
      case 'gear':
        return <ListHeaderGear key="gear" filtersOn={props.filtersOn} {...visibility} onOpenSettings={props.onOpenSettings} onOpenSortFilters={props.onOpenSortFilters} />
      default:
        return null
    }
  }

  return (
    <div className="header-control-row flex items-center shrink-0">
      {controls.map(draw)}
      {chatPaneHidden && !isSearching && <ShowMessagesButton />}
    </div>
  )
}

/** List / Board, icons only — always, not just below a width (AWTD-1167). */
export function ListViewToggle(props: {
  hasProjectBoard: boolean
  taskViewMode: 'list' | 'board'
  onTaskViewModeChange?: (mode: 'list' | 'board') => void
  isSearching: boolean
}) {
  if (!props.hasProjectBoard) return null
  return (
    <TaskViewToggle
      labelClassName="sr-only"
      compact
      isOneColumn={false}
      hasProjectBoard
      chatAvailable={false}
      activeView="list"
      isSearching={props.isSearching}
      activePanel="tasks"
      taskViewMode={props.taskViewMode}
      onTaskViewModeChange={props.onTaskViewModeChange}
      onToggleActivePanel={undefined}
    />
  )
}
