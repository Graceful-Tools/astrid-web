"use client"

import { scrollBehavior } from "@/lib/design/reduced-motion"
import { BRAND } from '@/lib/brand/config'
import React, { useRef } from "react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Plus, ExternalLink, Settings, Search } from "lucide-react"
import { Pill } from "@/components/ui/pill"
import { getInitials } from "@/components/ui/profile-image"
import { SidebarIconColumn, SidebarCountSlot, SIDEBAR_GROUP, SIDEBAR_SECTION_HEADER, SIDEBAR_ROW_PADDING } from "./SidebarIconColumn"
import Image from "next/image"
import { useSidebarCollapsed } from "@/hooks/task-manager/useSidebarCollapsed"
import { SidebarToggleButton } from "./SidebarToggleButton"
import { NotificationBell } from "@/components/notification-bell"
import { useRouter } from "next/navigation"
import { useTranslations } from "@/lib/i18n/client"
import { ListItem } from "./ListItem"
import { SidebarSectionHeader } from "./SidebarSectionHeader"
import { useSidebarSectionHidden } from "@/hooks/task-manager/useSidebarSectionHidden"
import dynamic from "next/dynamic"
import { setSelectedProjectId, useSelectedProjectId } from "@/hooks/use-selected-project"
import { isListAdminOrOwner } from "@/lib/list-member-utils"
import { canUserEditTasks } from "@/lib/list-permissions"
import { isDomainList } from "@/lib/list-flavors"
import { useFeatureFlags } from "@/contexts/feature-flag-context"
import type { TaskList } from "@/types/task"

const SECTION_HEADER = SIDEBAR_SECTION_HEADER

// Only people with Project Mode see it (AWTD-1660), so it is not first-load JS.
const ProjectsSection = dynamic(() => import("./ProjectsSection").then(m => m.ProjectsSection), { ssr: false })

// A list row's Move to Project menu (ADEV-61). Lazy, like ProjectsSection: it decides Project
// Mode itself, so neither it nor the brand capabilities it reads are first-load JS. The plain row
// is its own fallback, so rows never blink while the menu's code arrives.
const LazyListProjectMenu = React.lazy(() => import("./ListProjectMenu").then(m => ({ default: m.ListProjectMenu })))

function ListProjectMenu({ children, ...props }: React.ComponentProps<typeof LazyListProjectMenu>) {
  return (
    <React.Suspense fallback={children}>
      <LazyListProjectMenu {...props}>{children}</LazyListProjectMenu>
    </React.Suspense>
  )
}

interface LeftSidebarProps {
  // Layout and responsive
  isMobile: boolean
  showHamburgerMenu: boolean
  showMobileSidebar: boolean
  sidebarRef: React.MutableRefObject<HTMLDivElement | null>

  // Data
  effectiveSession: any
  lists: TaskList[]
  publicLists: TaskList[]
  collaborativePublicLists: TaskList[]
  suggestedPublicLists: TaskList[]
  selectedListId: string

  // Memoized functions
  getFixedListTaskCountMemo: (listType: string) => number
  getSavedFilterTaskCountMemo: (list: TaskList) => number
  getTaskCountForListMemo: (listId: string) => number

  // Handlers
  setSelectedListId: (listId: string, fromFeatured?: boolean) => void
  setShowMobileSidebar: (show: boolean) => void
  setShowAddListModal: (show: boolean) => void
  setShowPublicBrowser: (show: boolean) => void
  setShowSettingsPopover?: (listId: string | null) => void
  onNavigateSettings?: (page: string) => void
  onLogoClick?: () => void
  activeView?: 'list' | 'settings' | 'search'
  onSelectSearch?: () => void

  // Swipe handlers (optional for backward compatibility)
  sidebarSwipeToDismiss?: {
    onTouchStart: (e: React.TouchEvent) => void
    onTouchMove: (e: React.TouchEvent) => void
    onTouchEnd: () => void
  }

  // Drag and drop state
  isTaskDragActive: boolean
  dragOverListId: string | null
  isShiftDrag: boolean
  onTaskDropOnList: (listId: string, options: { shiftKey: boolean }) => void
  onTaskDragEnter: (listId: string, shiftKey: boolean) => void
  onTaskDragLeave: (listId: string) => void
  onTaskDragOver: (shiftKey: boolean, listId: string) => void
  /** Make a new list inside a project and open it (AWTD-1703). */
  onCreateListInProject?: (projectId: string) => void
  /** Move a list into a project, or out with null: a row's menu or a header drop (ADEV-61). */
  onMoveListToProject?: (listId: string, projectId: string | null) => Promise<void> | void
  /** A project deleted from its sidebar header (ADEV-61). */
  onProjectDeleted?: (projectId: string, detachedListIds: string[]) => void
}

export function LeftSidebar({
  isMobile: isPhone,
  showHamburgerMenu,
  showMobileSidebar,
  sidebarRef,
  effectiveSession,
  lists,
  publicLists,
  collaborativePublicLists,
  suggestedPublicLists,
  selectedListId,
  getFixedListTaskCountMemo,
  getSavedFilterTaskCountMemo,
  getTaskCountForListMemo,
  setSelectedListId,
  setShowMobileSidebar,
  setShowAddListModal,
  setShowPublicBrowser,
  onNavigateSettings,
  onLogoClick,
  activeView = 'list',
  onSelectSearch,
  sidebarSwipeToDismiss,
  isTaskDragActive,
  dragOverListId,
  isShiftDrag,
  onTaskDropOnList,
  onTaskDragEnter,
  onTaskDragLeave,
  onTaskDragOver,
  onCreateListInProject,
  onMoveListToProject,
  onProjectDeleted
}: LeftSidebarProps) {
  // Phone and tablet both show the drawer and copy the iPhone and iPad apps; the desktop sidebar
  // copies the Mac app. The phone flag alone left the tablet with desktop rows (ADEV-1116).
  const isMobile = isPhone || showHamburgerMenu
  const router = useRouter()
  const { t } = useTranslations()
  // Off for everyone is an admin switch (ADEV-884): no public sections, and nothing opens the browser.
  const publicListsEnabled = useFeatureFlags().isEnabled('public_lists')
  const navigationRef = useRef<HTMLDivElement>(null)
  const currentUser = effectiveSession?.user
  // Project board open (AWTD-1660): no list is highlighted, and lists can be
  // dragged onto the board as rows.
  const selectedProjectId = useSelectedProjectId()
  // When not in list view, don't highlight any list
  const effectiveSelectedListId = activeView === 'list' && !selectedProjectId ? selectedListId : ''

  const handleListClick = (listId: string, fromFeatured?: boolean) => {
    setSelectedProjectId(null)
    // Always update state immediately for smooth UX
    setSelectedListId(listId, fromFeatured)

    // Scroll sidebar navigation to top on mobile
    if (navigationRef.current) {
      navigationRef.current.scrollTo({
        top: 0,
        behavior: scrollBehavior()
      })
    }

    // Update URL without navigation for real lists
    if (listId !== "my-tasks") {
      // Use replace to update URL without adding to history stack for rapid clicking
      window.history.replaceState(null, '', `/lists/${listId}`)
    } else {
      // For my-tasks, go back to home URL
      window.history.replaceState(null, '', '/')
    }

    if (showHamburgerMenu) {
      setShowMobileSidebar(false)
    }
  }

  const handleProjectClick = (projectId: string) => {
    setSelectedProjectId(projectId)
    if (showHamburgerMenu) setShowMobileSidebar(false)
  }

  const handleAddListClick = () => {
    setShowAddListModal(true)
    if (showHamburgerMenu) {
      setShowMobileSidebar(false)
    }
  }

  const handleSettingsClick = () => {
    if (onNavigateSettings) {
      onNavigateSettings('hub')
    } else {
      router.push('/settings')
    }
    if (showHamburgerMenu) {
      setShowMobileSidebar(false)
    }
  }

  // iOS's profile entry: the avatar opens Account, the gear opens the settings hub (ADEV-836 S7).
  const handleAccountClick = () => {
    if (onNavigateSettings) {
      onNavigateSettings('account')
    } else {
      router.push('/settings/account')
    }
    if (showHamburgerMenu) {
      setShowMobileSidebar(false)
    }
  }

  const handleSearchClick = () => {
    onSelectSearch?.()
    if (showHamburgerMenu) {
      setShowMobileSidebar(false)
    }
  }

  // Desktop only: the mobile / 2-column drawer has its own hamburger (AWTD-1163).
  const [collapsed, toggleCollapsed] = useSidebarCollapsed()
  const [favoritesHidden, toggleFavorites] = useSidebarSectionHidden("favorites")
  const [listsHidden, toggleLists] = useSidebarSectionHidden("lists")
  const [publicSharedHidden,togglePublicShared] = useSidebarSectionHidden("publicSharedLists")
  const [publicListsHidden, togglePublicLists] = useSidebarSectionHidden("publicLists")
  if (!showHamburgerMenu && collapsed) {
    // Zero width: the list header carries the hamburger that reopens it (ADEV-487).
    return <div className="w-0 shrink-0" data-testid="sidebar-rail" />
  }

  const canDropOnList = (list: TaskList) => {
    if (!isTaskDragActive) return false
    if (!currentUser) return false
    if (list.isVirtual) return false
    return canUserEditTasks(currentUser, list)
  }

  return (
    <div
      ref={sidebarRef}
      className={`theme-sidebar theme-border overflow-hidden flex flex-col ${
        showHamburgerMenu
          ? `app-sidebar-mobile ${showMobileSidebar ? 'app-sidebar-mobile-open' : ''}`
          : 'app-sidebar'
      }`}
      {...(sidebarSwipeToDismiss && {
        onTouchStart: sidebarSwipeToDismiss.onTouchStart,
        onTouchMove: sidebarSwipeToDismiss.onTouchMove,
        onTouchEnd: sidebarSwipeToDismiss.onTouchEnd,
      })}
    >
      {/* Scrollable Navigation */}
      <div ref={navigationRef} className="flex-1 min-h-0 overflow-y-auto scrollbar-hide sidebar-navigation">
        {/* Astrid brand header */}
        <div className="sidebar-brand pl-5 pr-3.5 pt-3 flex items-center justify-between gap-2">
          <button
            type="button"
            className="flex items-center space-x-2 cursor-pointer hover:opacity-80 transition-opacity min-w-0"
            title={t("navigation.goHome")}
            aria-label={t("navigation.goHome")}
            onClick={onLogoClick}
          >
            <Image
              src={BRAND.iconSmall}
              alt={BRAND.appName}
              width={28}
              height={28}
              className="rounded-sm"
            />
            <span className="text-lg font-semibold tracking-tight theme-text-primary">{BRAND.wordmark}</span>
          </button>
          {/* Search, inline at the far right of the brand header (AWTD-1180).
           *  Jon: "(a) but add search icon inline on far right. Logo left
           *  header with Astrid / brand logo on top left." ADEV-907: this icon
           *  is now the only way in; the "Search for tasks and users" nav row
           *  was removed as redundant. */}
          <div className="flex items-center gap-1 shrink-0">
            {/* Notifications beside search (AWTD-1357). The list header that
             *  used to hold the bell renders nothing on desktop, so there was
             *  no bell there at all; this header renders in every layout. */}
            <NotificationBell
              align="start"
              className="h-7 w-7 p-0 theme-text-muted hover:theme-text-primary"
              iconClassName="w-4 h-4"
            />
            <Button
              variant="ghost"
              size="sm"
              onClick={handleSearchClick}
              aria-label={t("search.open")}
              title={t("search.open")}
              className={`h-7 w-7 p-0 ${
                activeView === 'search'
                  ? "theme-text-primary"
                  : "theme-text-muted hover:theme-text-primary"
              }`}
            >
              <Search className="w-4 h-4" />
            </Button>
            {!showHamburgerMenu && <SidebarToggleButton collapsed={false} onToggle={toggleCollapsed} />}
          </div>
        </div>

        <div className="p-3">
          <div className="space-y-1">
            {/* My Tasks */}
            <div className={SIDEBAR_GROUP}>
            <Button
              variant="ghost"
              className={`w-full justify-start ${SIDEBAR_ROW_PADDING} ${
                isMobile ? 'mobile-list-item text-left' : ''
              } ${
                effectiveSelectedListId === "my-tasks"
                  ? "bg-theme-selected"
                  : "hover:theme-bg-hover"
              }`}
              onClick={() => handleListClick("my-tasks")}
            >
              <div className="flex items-center justify-between w-full">
                <div className="flex items-center gap-2 min-w-0">
                  <SidebarIconColumn>
                    <span data-testid="my-tasks-dot" className="w-3 h-3 rounded-full bg-brand" />
                  </SidebarIconColumn>
                  <span className="text-theme-primary">{t("navigation.myTasks")}</span>
                </div>
                <SidebarCountSlot><Pill>{getFixedListTaskCountMemo("my-tasks")}</Pill></SidebarCountSlot>
              </div>
            </Button>
            </div>

            {/* Favorites */}
            {lists.some(list => list.isFavorite) && (
              <div className="pt-3">
                <SidebarSectionHeader
                  title={t("navigation.favorites")}
                  hidden={favoritesHidden}
                  onToggle={toggleFavorites}
                  testId="sidebar-favorites-toggle"
                  typographyClassName={SECTION_HEADER}
                />
              </div>
            )}
            {!favoritesHidden && lists.some(list => list.isFavorite) && (
            <div className={SIDEBAR_GROUP}>
            {lists
              .filter(list => list.isFavorite)
              .filter((list, index, self) => {
                // Deduplicate lists by ID (keep first occurrence)
                return self.findIndex(l => l.id === list.id) === index
              })
              .sort((a, b) => (a.favoriteOrder || 0) - (b.favoriteOrder || 0))
              .map((list) => (
                <ListProjectMenu
                  key={list.id}
                  list={list}
                  currentUserId={currentUser?.id}
                  onMoveListToProject={onMoveListToProject}
                >
                  <ListItem
                    list={list}
                    selectedListId={effectiveSelectedListId}
                    isMobile={isMobile}
                    taskCount={list.isVirtual ? getSavedFilterTaskCountMemo(list) : getTaskCountForListMemo(list.id)}
                    onClick={handleListClick}
                    droppable={canDropOnList(list)}
                    isDragActive={isTaskDragActive}
                    isDropTarget={dragOverListId === list.id}
                    dropMode={isShiftDrag ? 'add' : 'move'}
                    onTaskDrop={(shiftKey) => onTaskDropOnList(list.id, { shiftKey })}
                    onTaskDragEnter={(shiftKey) => onTaskDragEnter(list.id, shiftKey)}
                    onTaskDragLeave={() => onTaskDragLeave(list.id)}
                    onTaskDragOver={onTaskDragOver}
                    listDraggable={Boolean(selectedProjectId) && !list.isVirtual}
                  />
                </ListProjectMenu>
              ))}
            </div>
            )}
          </div>
        </div>

        <ProjectsSection
          lists={lists}
          isMobile={isMobile}
          selectedProjectId={activeView === 'list' ? selectedProjectId : null}
          selectedListId={effectiveSelectedListId}
          onSelectProject={handleProjectClick}
          onListClick={handleListClick}
          getTaskCountForList={getTaskCountForListMemo}
          currentUserId={effectiveSession?.user?.id}
          onCreateListInProject={onCreateListInProject}
          onMoveListToProject={onMoveListToProject}
          onProjectDeleted={onProjectDeleted}
        />

        {/* Lists */}
        <div className="p-3 mt-4">
          <SidebarSectionHeader
            title={t("navigation.lists")}
            hidden={listsHidden}
            onToggle={toggleLists}
            testId="sidebar-lists-toggle"
            typographyClassName={SECTION_HEADER}
            action={listsHidden || isMobile ? undefined : (
              <Button
                size="sm"
                className="h-5 w-5 shrink-0 rounded-md bg-brand p-0 text-brand-foreground hover:bg-brand-hover"
                aria-label={t("navigation.addList")}
                title={t("navigation.addList")}
                data-testid="sidebar-add-list"
                onClick={handleAddListClick}
              >
                <Plus className="h-3.5 w-3.5" />
              </Button>
            )}
          />
          {!listsHidden && (
          <div className={SIDEBAR_GROUP}>
            {/* The app's first row of Lists; the desktop has the "+" in the heading (ADEV-1116). */}
            {isMobile && (
              <Button
                variant="ghost"
                className={`w-full justify-start ${SIDEBAR_ROW_PADDING} mobile-list-item text-left hover:theme-bg-hover`}
                data-testid="sidebar-add-list"
                onClick={handleAddListClick}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <SidebarIconColumn>
                    <span className="flex h-4 w-4 items-center justify-center rounded-full bg-brand text-brand-foreground">
                      <Plus aria-hidden="true" className="h-3 w-3" />
                    </span>
                  </SidebarIconColumn>
                  <span className="truncate text-brand">{t("navigation.addList")}</span>
                </span>
              </Button>
            )}
            {/* Lists */}
            {lists
              .filter(list => !list.isFavorite)
              // Labels and board columns are not destinations — they render as
              // chips and columns respectively (task 60f5849d).
              .filter(isDomainList)
              .filter(list => {
                // Exclude public lists that the user doesn't own or admin
                if (list.privacy === 'PUBLIC') {
                  return effectiveSession?.user?.id ?
                    isListAdminOrOwner(list, effectiveSession.user.id) : false
                }
                return true
              })
              .filter((list, index, self) => {
                // Deduplicate lists by ID (keep first occurrence)
                return self.findIndex(l => l.id === list.id) === index
              })
              .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
              .map((list) => (
                <ListProjectMenu
                  key={list.id}
                  list={list}
                  currentUserId={currentUser?.id}
                  onMoveListToProject={onMoveListToProject}
                >
                  <ListItem
                    list={list}
                    selectedListId={effectiveSelectedListId}
                    isMobile={isMobile}
                    taskCount={list.isVirtual ? getSavedFilterTaskCountMemo(list) : getTaskCountForListMemo(list.id)}
                    onClick={handleListClick}
                    droppable={canDropOnList(list)}
                    isDragActive={isTaskDragActive}
                    isDropTarget={dragOverListId === list.id}
                    dropMode={isShiftDrag ? 'add' : 'move'}
                    onTaskDrop={(shiftKey) => onTaskDropOnList(list.id, { shiftKey })}
                    onTaskDragEnter={(shiftKey) => onTaskDragEnter(list.id, shiftKey)}
                    onTaskDragLeave={() => onTaskDragLeave(list.id)}
                    onTaskDragOver={onTaskDragOver}
                    listDraggable={Boolean(selectedProjectId) && !list.isVirtual}
                  />
                </ListProjectMenu>
              ))}
          </div>
          )}
        </div>

        {/* Public Shared Lists */}
        {publicListsEnabled && collaborativePublicLists && collaborativePublicLists.length > 0 && (
          <div className="p-3 mt-4">
            <SidebarSectionHeader
              title={t("navigation.publicSharedLists")}
              hidden={publicSharedHidden}
              onToggle={togglePublicShared}
              testId="sidebar-public-shared-lists-toggle"
              typographyClassName={SECTION_HEADER}
            />
            {!publicSharedHidden && (<>
            <div className={SIDEBAR_GROUP}>
              {/* Show max 2 collaborative lists that user doesn't already own/admin */}
              {collaborativePublicLists
                .filter(list => {
                  // Exclude public lists that user owns/admins (they already appear in "Lists" section)
                  if (effectiveSession?.user?.id) {
                    return !isListAdminOrOwner(list, effectiveSession.user.id)
                  }
                  return true
                })
                .slice(0, 2).map((list) => (
                <ListItem
                  key={list.id}
                  list={list}
                  selectedListId={effectiveSelectedListId}
                  isMobile={isMobile}
                  taskCount={list.taskCount ?? 0}
                  onClick={(listId) => handleListClick(listId, true)}
                />
              ))}
            </div>

            {/* See all collaborative lists link */}
            {collaborativePublicLists.length > 2 && (
              <button
                onClick={() => setShowPublicBrowser(true)}
                className="w-full mt-2 px-4 py-2 text-sm text-brand hover:bg-theme-hover rounded-lg transition-colors text-left"
              >
                {t("navigation.seeAllCollaborative")}
              </button>
            )}
            </>)}
          </div>
        )}

        {/* Public Lists */}
        {publicListsEnabled && suggestedPublicLists && suggestedPublicLists.length > 0 && (
          <div className="p-3 mt-4">
            <SidebarSectionHeader
              title={t("navigation.publicLists")}
              hidden={publicListsHidden}
              onToggle={togglePublicLists}
              testId="sidebar-public-lists-toggle"
              typographyClassName={SECTION_HEADER}
            />
            {!publicListsHidden && (<>
            <div className={SIDEBAR_GROUP}>
              {/* Show max 2 suggested lists that user doesn't already own/admin */}
              {suggestedPublicLists
                .filter(list => {
                  // Exclude public lists that user owns/admins (they already appear in "Lists" section)
                  if (effectiveSession?.user?.id) {
                    return !isListAdminOrOwner(list, effectiveSession.user.id)
                  }
                  return true
                })
                .slice(0, 2).map((list) => (
                <ListItem
                  key={list.id}
                  list={list}
                  selectedListId={effectiveSelectedListId}
                  isMobile={isMobile}
                  taskCount={list.taskCount ?? 0}
                  onClick={(listId) => handleListClick(listId, true)}
                />
              ))}
            </div>

            {/* See all suggested lists link */}
            {suggestedPublicLists.length > 2 && (
              <button
                onClick={() => setShowPublicBrowser(true)}
                className="w-full mt-2 px-4 py-2 text-sm text-brand hover:bg-theme-hover rounded-lg transition-colors text-left"
              >
                {t("navigation.seeAllSuggested")}
              </button>
            )}
            </>)}

            <div className="pb-16"></div>
          </div>
        )}
      </div>

      {/* Fixed Footer — Settings with user avatar */}
      <div className="sidebar-account border-t border-[rgb(var(--theme-border))] shrink-0">
        <div className="flex items-center gap-1 py-3 pl-4 pr-3">
          <Button
            variant="ghost"
            onClick={handleAccountClick}
            className={`flex-1 min-w-0 h-auto p-1 justify-start ${
              activeView === 'settings' ? "bg-theme-selected" : "hover:theme-bg-hover"
            }`}
          >
            <div className="flex items-center space-x-3 w-full min-w-0">
              <Avatar className="w-10 h-10 rounded-full shrink-0">
                <AvatarImage src={effectiveSession.user.image || undefined} />
                <AvatarFallback className="text-sm font-semibold">
                  {getInitials(effectiveSession.user.name || effectiveSession.user.email)}
                </AvatarFallback>
              </Avatar>
              <span className="truncate text-sm font-medium flex-1 text-left text-theme-primary">{effectiveSession.user.name}</span>
            </div>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            data-testid="sidebar-gear"
            aria-label={t("userMenu.settings")}
            onClick={handleSettingsClick}
            className="h-8 w-8 shrink-0 text-theme-secondary hover:theme-bg-hover"
          >
            <Settings className="w-4 h-4" />
          </Button>
        </div>
      </div>
    </div>
  )
}
