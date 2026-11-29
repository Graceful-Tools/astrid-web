"use client"

import React, { useState } from "react"
import { useTranslations } from "@/lib/i18n/client"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { SettingsModalShell } from "./list-settings/SettingsModalShell"
import { ListMembership } from "./list-membership"
import { ListAdminSettings } from "./list-admin-settings"
import type { ProjectBoardColumn } from "@/lib/project-status"
import { ManageStatusesPanel } from "./list-admin/ManageStatusesPanel"
import type { TaskList, User } from "../types/task"
import { Lock, Unlock, Users, Settings, KanbanSquare, BarChart3 } from "lucide-react"
import { ListInsightsPanel } from "./list-insights/ListInsightsPanel"
import { GoalChips } from "./projects/GoalChips"
import { useProjectMode } from "@/hooks/use-project-mode"
import { useFeatureFlags } from "@/contexts/feature-flag-context"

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
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children: React.ReactNode
  // No longer need local filter props as they will be loaded from database
}

/** Literal class names, so Tailwind's scanner sees every one it may need. */
const TAB_GRID_COLS: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4',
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
  open = false,
  onOpenChange = () => {},
  children,
  // No longer need local filter props
}: ListSettingsPopoverProps) {
  const { t } = useTranslations()
  const projectMode = useProjectMode()
  // Membership is the first tab now that Sort & Filters has moved out to its
  // own control: what remains in this modal is what the list IS, shared by
  // everyone who can see it. (Task aa4e7eb0.)
  const [activeTab, setActiveTab] = useState("membership")

  // The Statuses tab manages board columns — only relevant when this list has a
  // board enabled and the viewer can edit settings.
  // With the project settings screen on, statuses are edited there (ADEV-430).
  const projectScreen = useFeatureFlags().isEnabled("project_settings_v2")
  const showStatusesTab = canEditSettings && Boolean(list.projectId) && !projectScreen

  // Insights (AWTD-1329) are for everyone who can see the list — but a saved
  // filter has no tasks of its own to report on.
  const showInsightsTab = !list.isVirtual
  const tabCount = 1 + Number(showInsightsTab) + Number(showStatusesTab) + Number(canEditSettings)

  // Ensure activeTab is valid for non-admin users
  React.useEffect(() => {
    if (!canEditSettings && activeTab === "admin") {
      setActiveTab("membership")
    }
    if (!showStatusesTab && activeTab === "statuses") {
      setActiveTab("membership")
    }
    if (!showInsightsTab && activeTab === "insights") {
      setActiveTab("membership")
    }
  }, [canEditSettings, showStatusesTab, showInsightsTab, activeTab])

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
            <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
              {/* One fewer column than before: Sort & Filters moved out to its
                  own popover (task aa4e7eb0). With only Membership left for a
                  viewer who cannot edit settings, the list still renders as a
                  single full-width tab rather than a stranded half. */}
              <TabsList className={`grid w-full ${TAB_GRID_COLS[tabCount]}`}>
                <TabsTrigger value="membership" className="flex items-center space-x-1 text-xs">
                  <Users className="w-3 h-3" />
                  <span>{t('lists.membership')}</span>
                </TabsTrigger>
                {showInsightsTab && (
                  <TabsTrigger value="insights" className="flex items-center space-x-1 text-xs">
                    <BarChart3 className="w-3 h-3" />
                    <span>{t('listInsights.tab')}</span>
                  </TabsTrigger>
                )}
                {showStatusesTab && (
                  <TabsTrigger value="statuses" className="flex items-center space-x-1 text-xs">
                    <KanbanSquare className="w-3 h-3" />
                    <span>{t('listSettings.statusesTab')}</span>
                  </TabsTrigger>
                )}
                {canEditSettings && (
                  <TabsTrigger value="admin" className="flex items-center space-x-1 text-xs">
                    <Settings className="w-3 h-3" />
                    <span>{t('listSettings.adminSettings')}</span>
                  </TabsTrigger>
                )}
              </TabsList>

              <div className="p-4 pb-40 md:pb-4">
                <TabsContent value="membership" className="mt-0">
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

                {showInsightsTab && (
                  <TabsContent value="insights" className="mt-0">
                    {/* Mounted only while selected, so opening settings costs no query. */}
                    {activeTab === "insights" && <ListInsightsPanel listId={list.id} />}
                  </TabsContent>
                )}

                {showStatusesTab && (
                  <TabsContent value="statuses" className="mt-0">
                    <ManageStatusesPanel
                      statuses={statuses}
                      onChanged={() => onStatusesChanged?.()}
                      projectId={list.projectId!}
                    />
                  </TabsContent>
                )}

                {canEditSettings && (
                  <TabsContent value="admin" className="mt-0">
                    {projectMode && list.projectId && !list.isVirtual && (
                      <div className="mb-4">
                        <GoalChips kind="list" id={list.id} projectId={list.projectId} canEdit={canEditSettings} />
                      </div>
                    )}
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
                      onProjectBoardCreated={onProjectBoardCreated}
                      onProjectBoardRemoved={onProjectBoardRemoved}
                    />
                  </TabsContent>
                )}
              </div>
            </Tabs>
    </SettingsModalShell>
  )
}
