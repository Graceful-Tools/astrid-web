"use client"

import React, { useState } from "react"
import { useTranslations } from "@/lib/i18n/client"
import { TabsContent } from "@/components/ui/tabs"
import { SettingsModalShell } from "./list-settings/SettingsModalShell"
import { SettingsTabs } from "./list-settings/SettingsTabs"
import { ListMembership } from "./list-membership"
import { ListAdminSettings } from "./list-admin-settings"
import type { ProjectBoardColumn } from "@/lib/project-status"
import { ListAgentsSettings } from "./list-settings/ListAgentsSettings"
import type { TaskList, User } from "../types/task"
import { Lock, Unlock } from "lucide-react"
import { ListSortAndFilters } from "./list-sort-and-filters"
import { listSettingsTabs, type ListSettingsTabId } from "@/lib/list-settings-layout"
import { ListInsightsPanel } from "./list-insights/ListInsightsPanel"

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
  /** The Filters tab's favourite control; without it the panel calls the API itself. */
  onFavoriteToggle?: (listId: string) => void
  /** The lists the Filters tab's "in lists" can name (ADEV-701). */
  lists?: TaskList[]
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children: React.ReactNode
  // No longer need local filter props as they will be loaded from database
}

const TAB_TITLE_KEYS: Record<ListSettingsTabId, string> = {
  filters: 'listSettings.filtersTab',
  members: 'lists.members',
  insights: 'listInsights.tab',
  admin: 'listSettings.adminTab',
  projectAgents: 'listSettings.agentsTab',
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
  // Opens on Filters, as the iPad does (ADEV-1233). Which tabs, in what order, is astrid-core's
  // rule (ADEV-536).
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
    >
            {/* Filters, Members, Insights, Admin, then Project & Agents, as astrid-core's `listSettings`
                says (ADEV-536); a viewer who cannot edit settings gets the first three. */}
            <SettingsTabs tabs={tabs.map(id => ({ id, title: t(TAB_TITLE_KEYS[id]) }))} active={activeTab} onChange={setActiveTab}>
                <TabsContent value="filters" className="mt-0 space-y-4">
                  {/* The one tab that is the viewer's own, not the list's (task aa4e7eb0). */}
                  <p className="text-sm theme-text-muted">{t('listSettings.sortAndFiltersAreYours')}</p>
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
                    onLeftProject={() => {
                      onOpenChange(false)
                      onStatusesChanged?.()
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
            </SettingsTabs>
    </SettingsModalShell>
  )
}
