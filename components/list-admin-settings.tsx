"use client"

import { useTranslations } from "@/lib/i18n/client"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { EnhancedListImageDisplay } from "./enhanced-list-image-display"
import type { TaskList, User } from "../types/task"
import { BoardViewSection } from "@/components/list-admin/BoardViewSection"
import { DeleteListSection } from "@/components/list-admin/DeleteListSection"
import { RecentlyCompletedWindowSection } from "@/components/list-admin/RecentlyCompletedWindowSection"
import { ExternalSyncSection } from "./list-admin/ExternalSyncSection"
import { ListNameSection } from "@/components/list-admin/ListNameSection"
import { ListColorSection } from "@/components/list-admin/ListColorSection"
import { AgentInstructionsSection } from "@/components/list-admin/AgentInstructionsSection"
import { DefaultTaskSettingsSection } from "@/components/list-admin/DefaultTaskSettingsSection"
import { ListAiAgentSection } from "@/components/list-admin/ListAiAgentSection"
import { ListIdSection } from "@/components/list-admin/ListIdSection"
import { useFeatureFlags } from "@/contexts/feature-flag-context"
import dynamic from "next/dynamic"

// The orchestration policy (AWTD-1693) loads only when list settings open, so it costs no route
// its first load (npm run check:bundle).
const OrchestrationPolicySection = dynamic(() => import("@/components/list-admin/OrchestrationPolicySection"), { ssr: false })

interface ListAdminSettingsProps {
  list: TaskList
  currentUser: User
  canEditSettings: boolean
  onUpdate: (list: TaskList) => void
  onDelete: (listId: string) => void
  onEditName?: () => void
  onEditImage?: () => void
  onProjectBoardCreated?: (projectLists: TaskList[]) => void
  onProjectBoardRemoved?: (projectId: string, detachedListIds: string[]) => void
}

export function ListAdminSettings({
  list,
  currentUser,
  canEditSettings,
  onUpdate,
  onDelete,
  onEditName,
  onEditImage,
  onProjectBoardCreated,
  onProjectBoardRemoved
}: ListAdminSettingsProps) {
  const { t } = useTranslations()
  // The project's settings moved to the project screen (ADEV-430): list settings keeps list things.
  const projectScreen = useFeatureFlags().isEnabled("project_settings_v2")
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

      {/* Project Status Board */}
      <BoardViewSection
        list={list}
        currentUserId={currentUser.id}
        canEditSettings={canEditSettings}
        onUpdate={onUpdate}
        onProjectBoardCreated={onProjectBoardCreated}
        onProjectBoardRemoved={onProjectBoardRemoved}
      />

      {/* Everything AI about this list: model, repo, per-list loop */}
      <ListAiAgentSection list={list} canEditSettings={canEditSettings} onUpdate={onUpdate} />

      {/* Orchestration policy: who takes Ready work, what agents may do alone, who they ask */}
      {canEditSettings && <OrchestrationPolicySection list={list} followsProject={projectScreen} />}

      {/* Agent Instructions (List Description) */}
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
