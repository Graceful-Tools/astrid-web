"use client"

import React, { useState } from "react"
import { useTranslations } from "@/lib/i18n/client"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { SettingsModalShell } from "./list-settings/SettingsModalShell"
import { ListMembership } from "./list-membership"
import { ListAdminSettings } from "./list-admin-settings"
import type { ProjectBoardColumn } from "@/lib/project-status"
import { ListAgentsSettings } from "./list-settings/ListAgentsSettings"
import type { TaskList, User } from "../types/task"
import { Lock, Unlock } from "lucide-react"
import { listSettingsTabs, type ListSettingsTabId } from "@/lib/list-settings-layout"
import { ListInsightsPanel } from "./list-insights/ListInsightsPanel"
import { ListSortAndFilters } from "./list-sort-and-filters"

interface ListSettingsPopoverProps {
  list: TaskList
  currentUser: User
  availableUsers: User[]
  canEditSettings: boolean
  onUpdate: (list: TaskList) => void
  onDelete: (listId: string) => void
  onLeave?: (list: TaskList, isOwnerLeaving?: boolean) => void
  onEditName?: () => void
  onEditImage?: () => void
  onProjectBoardCreated?: (projectLists: TaskList[]) => void
  onProjectBoardRemoved?: (projectId: string, detachedListIds: string[]) => void
  /** The user's global board status lists (Ready/Doing/Waiting + custom). */
  statuses?: ProjectBoardColumn[]
  /** Reload lists after a status column is renamed/reordered/added. */
  onStatusesChanged?: () => void
  /** Passed to the Filters tab (ADEV-1233). */
  onFavoriteToggle?: (listId: string) => void
  /** The lists "in lists" can name (ADEV-701). */
  lists?: TaskList[]
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children: React.ReactNode
  // No longer need local filter props as they will be loaded from database
}

const TAB_TITLE_KEYS: Record<ListSettingsTabId, string> = {
  filters: 'listSettings.filtersTab',
  members: 'lists.membership',
  insights: 'listInsights.tab',
  admin: 'listSettings.adminTab',
  projectAgents: 'listSettings.agentsTab',
}

/** Literal class names, so Tailwind's scanner sees every one it may need. */
const TAB_GRID_COLS: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4',
  5: 'grid-cols-5',
}

export function ListSettingsPopover({
  list,
  currentUser,
  availableUsers,
  canEditSettings,
  onUpdate,
  onDelete,
  onLeave,
  onEditName,
  onEditImage,
  onProjectBoardCreated,
  onProjectBoardRemoved,
  statuses = [],
  onStatusesChanged,
  onFavoriteToggle,
  lists,
  open = false,
  onOpenChange = () => {},
  children,
  // No longer need local filter props
}: ListSettingsPopoverProps) {
  const { t } = useTranslations()
  // Opens on Filters, as the iPad sheet does (ADEV-1233). Which tabs follow is astrid-core's rule (ADEV-536).
  const [activeTab, setActiveTab] = useState<ListSettingsTabId>("filters")
  const tabs = listSettingsTabs({ isSavedFilter: Boolean(list.isVirtual), canEditSettings })

  // Ensure activeTab is valid when the viewer's tabs change
  React.useEffect(() => {
    if (!tabs.includes(activeTab)) setActiveTab("filters")
  }, [tabs, activeTab])

  return (
    <SettingsModalShell
      open={open}
      onOpenChange={onOpenChange}
      header={
        <>
          <h2 className="text-lg font-semibold theme-text-primary">
            {t(canEditSettings ? 'listSettings.listSettingsTitle' : 'listSettings.listDetailsTitle')}
          </h2>
          {list.privacy === "PRIVATE"
            ? <Lock className="w-4 h-4 theme-text-muted" />
            : <Unlock className="w-4 h-4 theme-text-muted" />}
        </>
      }
      variant="settings"
    >
            <Tabs value={activeTab} onValueChange={value => setActiveTab(value as ListSettingsTabId)} className="w-full">
              {/* Filters, Members, Insights, Admin, then Project & Agents, as astrid-core's `listSettings`
                  says for every client (ADEV-536, ADEV-1233); a viewer who cannot edit settings gets
                  Filters, Members and Insights. Text-only segments in a pill, like the iPad sheet. */}
              <TabsList className={`grid ${TAB_GRID_COLS[tabs.length]} mx-4 mt-3 h-auto`}>
                {tabs.map(id => (
                  <TabsTrigger key={id} value={id} className="px-1 text-xs sm:text-sm">
                    <span className="truncate">{t(TAB_TITLE_KEYS[id])}</span>
                  </TabsTrigger>
                ))}
              </TabsList>

              <div className="p-4 pb-40 md:pb-4">
                <TabsContent value="filters" className="mt-0">
                  <div className="mb-3 text-sm theme-text-muted">{t('listSettings.sortAndFiltersAreYours')}</div>
                  <ListSortAndFilters
                    list={list}
                    currentUser={currentUser}
                    onUpdate={onUpdate}
                    onFavoriteToggle={onFavoriteToggle}
                    canEditSettings={canEditSettings}
                    lists={lists}
                  />
                </TabsContent>

                <TabsContent value="members" className="mt-0">
                  <ListMembership
                    list={list}
                    currentUser={currentUser}
                    canEditSettings={canEditSettings}
                    onUpdate={onUpdate}
                    onLeave={(list, isOwnerLeaving) => {
                      if (onLeave) {
                        onLeave(list, isOwnerLeaving)
                        onOpenChange(false)
                      }
                    }}
                  />
                </TabsContent>

                {tabs.includes("insights") && (
                  <TabsContent value="insights" className="mt-0">
                    {/* Mounted only while selected, so opening settings costs no query. */}
                    {activeTab === "insights" && <ListInsightsPanel listId={list.id} />}
                  </TabsContent>
                )}

                {tabs.includes("admin") && (
                  <TabsContent value="admin" className="mt-0">
                    <ListAdminSettings
                      list={list}
                      currentUser={currentUser}
                      canEditSettings={canEditSettings}
                      onUpdate={onUpdate}
                      onDelete={(listId) => {
                        onDelete(listId)
                        onOpenChange(false)
                      }}
                      onEditName={onEditName}
                      onEditImage={onEditImage}
                    />
                  </TabsContent>
                )}

                {tabs.includes("projectAgents") && (
                  <TabsContent value="projectAgents" className="mt-0">
                    {/* Mounted only while selected: its goals and policy reads cost nothing until opened. */}
                    {activeTab === "projectAgents" && (
                      <ListAgentsSettings
                        list={list}
                        canEditSettings={canEditSettings}
                        onUpdate={onUpdate}
                        currentUserId={currentUser.id}
                        onProjectBoardCreated={onProjectBoardCreated}
                        onProjectBoardRemoved={onProjectBoardRemoved}
                        statuses={statuses}
                        onStatusesChanged={onStatusesChanged}
                      />
                    )}
                  </TabsContent>
                )}
              </div>
            </Tabs>
    </SettingsModalShell>
  )
}
