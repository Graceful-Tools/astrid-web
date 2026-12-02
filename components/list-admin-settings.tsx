"use client"

import { useTranslations } from "@/lib/i18n/client"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { EnhancedListImageDisplay } from "./enhanced-list-image-display"
import type { TaskList, User } from "../types/task"
import { AgentInstructionsSection } from "@/components/list-admin/AgentInstructionsSection"
import { DeleteListSection } from "@/components/list-admin/DeleteListSection"
import { RecentlyCompletedWindowSection } from "@/components/list-admin/RecentlyCompletedWindowSection"
import { ExternalSyncSection } from "./list-admin/ExternalSyncSection"
import { ListNameSection } from "@/components/list-admin/ListNameSection"
import { ListColorSection } from "@/components/list-admin/ListColorSection"
import { DefaultTaskSettingsSection } from "@/components/list-admin/DefaultTaskSettingsSection"
import { ListIdSection } from "@/components/list-admin/ListIdSection"
import type { ProjectBoardColumn } from "@/lib/project-status"

interface ListAdminSettingsProps {
  list: TaskList
  currentUser: User
  canEditSettings: boolean
  onUpdate: (list: TaskList) => void
  onDelete: (listId: string) => void
  onEditName?: () => void
  onEditImage?: () => void
  /** The board, its columns and rows moved to the Project & Agents tab (ADEV-530); ignored here. */
  onProjectBoardCreated?: (projectLists: TaskList[]) => void
  onProjectBoardRemoved?: (projectId: string, detachedListIds: string[]) => void
  statuses?: ProjectBoardColumn[]
  onStatusesChanged?: () => void
}

export function ListAdminSettings({
  list,
  currentUser,
  canEditSettings,
  onUpdate,
  onDelete,
  onEditName,
  onEditImage,
}: ListAdminSettingsProps) {
  const { t } = useTranslations()
  return (
    <div className="space-y-4">
      {/* List Name */}
      <ListNameSection list={list} canEditSettings={canEditSettings} onUpdate={onUpdate} />

      {/* List Color — what marks a list wherever its image is not drawn. */}
      <ListColorSection list={list} canEditSettings={canEditSettings} onUpdate={onUpdate} />

      {/* Enhanced List Image Display */}
      {(
        <div className="flex items-center justify-between">
          <Label className="text-sm theme-text-secondary">{t('lists.image')}</Label>
          <EnhancedListImageDisplay
            list={list}
            canEdit={canEditSettings}
            onImageClick={onEditImage}
            size="thumbnail"
            showEditOverlay={true}
            className="rounded-full"
          />
        </div>
      )}

      {/* Description: the instructions an agent reads (moved here from Agents, ADEV-530). */}
      <AgentInstructionsSection list={list} canEditSettings={canEditSettings} onUpdate={onUpdate} />

      <div className="border-b theme-border"></div>

      {/* Default task settings */}
      <DefaultTaskSettingsSection list={list} canEditSettings={canEditSettings} onUpdate={onUpdate} />

      {/* External sync: GitHub Issues / Google Tasks list links */}
      <ExternalSyncSection list={list} />

      {/* Advanced Settings: Recently Completed window */}
      <RecentlyCompletedWindowSection
        list={list}
        canEditSettings={canEditSettings}
        onUpdate={onUpdate}
      />

      {/* List ID (for API/OAuth integration) */}
      <ListIdSection list={list} />

      {/* Delete List */}
      <DeleteListSection list={list} canEditSettings={canEditSettings} onDelete={onDelete} />
    </div>
  )
}
