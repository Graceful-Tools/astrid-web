"use client"

/**
 * Project settings: who is in the project, its name and colour, which lists are in it and delete, and
 * its goals, board and agents. It is the list settings modal with that modal's own Members and
 * Project & Agents tabs (ADEV-1632, ADEV-1684); which tabs, and in what order, is astrid-core's
 * (`settingsLayout`). Without the `project_members` flag it has no tabs, and only what Admin holds.
 * Opened by the board's gear and by Settings → Projects. Save writes the name and colour; everything
 * else writes at once. The body is the one thing that scrolls, with the Admin tab's actions under it
 * (ADEV-1677).
 */
import React from "react"
import dynamic from "next/dynamic"
import { useSession } from "next-auth/react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { TabsContent } from "@/components/ui/tabs"
import { SettingsModalShell } from "@/components/list-settings/SettingsModalShell"
import { SettingsTabs } from "@/components/list-settings/SettingsTabs"
import { AccessChangeConfirm } from "@/components/projects/AccessChangeConfirm"
import { ProjectListsSection } from "@/components/projects/ProjectListsSection"
import { useFeatureFlags } from "@/contexts/feature-flag-context"
import { apiCall, apiPatch, refusalReason } from "@/lib/api"
import { DEFAULT_LIST_COLOR, LIST_COLOR_PALETTE } from "@/lib/brand/colors"
import { removeLoadedProject, renameLoadedProject } from "@/lib/client-projects"
import { mayAdministerProject, mayDeleteProject } from "@/lib/list-project-moves"
import { SETTINGS_TAB_TITLE_KEYS, settingsLayout, type ListSettingsTabId } from "@/lib/list-settings-layout"
import { PROJECT_MEMBERS_FEATURE_KEY } from "@/lib/project-members-shared"
import { getProjectBoardColumns } from "@/lib/project-status"
import { useTranslations } from "@/lib/i18n/client"
import { useProjectCustomStates } from "@/hooks/useProjectCustomStates"
import { useUserLists } from "@/hooks/use-user-lists"
import { loadWhenOnline } from "@/lib/load-when-online"
import type { TaskList } from "@/types/task"

// List settings' own tabs, loaded when they are opened, so no route pays for them in its first load
// (npm run check:bundle).
const ListMembership = dynamic(
  () => loadWhenOnline(() => import("@/components/list-membership")).then(module => module.ListMembership),
  { ssr: false },
)
const ListAgentsSettings = dynamic(
  () => loadWhenOnline(() => import("@/components/list-settings/ListAgentsSettings")).then(module => module.ListAgentsSettings),
  { ssr: false },
)

interface ProjectGroupDialogProps {
  projectId: string
  projectName: string
  projectColor?: string | null
  /** The project as saved, so a list can follow an edit without a reload. */
  onSaved?: (changes: { name: string; color: string }) => void
  /** Makes each list's name open that list's settings. */
  onOpenList?: (list: TaskList) => void
  /** The owner may delete the group; the lists stay. Needs the project's owner. */
  project?: { id: string; key?: string | null; ownerId?: string | null; members?: Array<{ userId: string; role?: string | null }> | null }
  /** The reader left the project: read the lists again, some are gone. */
  onLeftProject?: () => void
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function ProjectGroupDialog({
  projectId,
  projectName,
  projectColor,
  onSaved,
  onOpenList,
  project,
  onLeftProject,
  open,
  onOpenChange,
}: ProjectGroupDialogProps) {
  const { t } = useTranslations()
  const formId = React.useId()
  const { data: session } = useSession()
  const userId = (session?.user as { id?: string } | undefined)?.id ?? ""
  const { lists, reload: reloadLists } = useUserLists(open)
  const hasMembers = useFeatureFlags().isEnabled(PROJECT_MEMBERS_FEATURE_KEY)
  // Opens on the first tab, as a list's settings do. Both callers open it for those who run the project.
  const canEditSettings = project ? mayAdministerProject(userId, project) : true
  const tabs = settingsLayout({ settingsFor: "project", canEditSettings }).map(({ id }) => id)
  const [tab, setTab] = React.useState<ListSettingsTabId>("members")
  const columns = getProjectBoardColumns(useProjectCustomStates(open && hasMembers ? projectId : null))
  const ownLists = React.useMemo(
    () => lists && lists.filter(list => list.projectId === projectId && list.listType !== "status"),
    [lists, projectId],
  )
  const storedColor = projectColor ?? DEFAULT_LIST_COLOR
  const [name, setName] = React.useState(projectName)
  const [color, setColor] = React.useState(storedColor)
  const [saving, setSaving] = React.useState(false)
  const [failed, setFailed] = React.useState(false)
  const [confirmingDelete, setConfirmingDelete] = React.useState(false)
  const [deleteBusy, setDeleteBusy] = React.useState(false)
  const [deleteError, setDeleteError] = React.useState<string | null>(null)

  // Only on opening: a rename made elsewhere must not move the reader off their tab.
  React.useEffect(() => {
    if (open) setTab("members")
  }, [open])

  React.useEffect(() => {
    if (open) {
      setName(projectName)
      setColor(storedColor)
      setFailed(false)
    }
  }, [open, projectName, storedColor])

  const trimmed = name.trim()
  const colorChanged = color.toLowerCase() !== storedColor.toLowerCase()

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!trimmed || saving) return
    if (trimmed === projectName && !colorChanged) {
      onOpenChange(false)
      return
    }
    setSaving(true)
    setFailed(false)
    try {
      await apiPatch(`/api/v1/projects/${projectId}`, {
        ...(trimmed !== projectName ? { name: trimmed } : {}),
        ...(colorChanged ? { color } : {}),
      })
      if (trimmed !== projectName) renameLoadedProject(projectId, trimmed)
      onSaved?.({ name: trimmed, color })
      onOpenChange(false)
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }

  const confirmDelete = async () => {
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await apiCall(`/api/v1/projects/${projectId}`, { method: "DELETE" })
      removeLoadedProject(projectId)
      setConfirmingDelete(false)
      onOpenChange(false)
    } catch (error) {
      setDeleteError(refusalReason(error) ?? t("projectMode.deleteProjectFailed"))
    } finally {
      setDeleteBusy(false)
    }
  }

  const mayDelete = project ? mayDeleteProject(userId, project) : false

  const actions = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {mayDelete ? (
        <Button
          type="button"
          variant="outline"
          className="text-danger"
          data-testid="project-settings-delete"
          onClick={() => setConfirmingDelete(true)}
        >
          {t("projectMode.deleteProject")}
        </Button>
      ) : <span />}
      <div className="flex gap-2">
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
          {t("projectMode.settingsCancel")}
        </Button>
        <Button type="submit" form={formId} disabled={!trimmed || saving} data-testid="project-settings-save">
          {t("projectMode.settingsSave")}
        </Button>
      </div>
    </div>
  )

  const admin = (
    <form id={formId} onSubmit={event => void save(event)} className="space-y-4">
      <label className="block space-y-1 text-sm theme-text-primary">
        {t("projectMode.settingsNameLabel")}
        {/* Behind a tab the focus stays on the tab that was chosen. */}
        <Input autoFocus={!hasMembers} value={name} onChange={event => setName(event.target.value)} data-testid="project-settings-name" />
      </label>
      <div className="flex items-center justify-between text-sm theme-text-primary">
        {t("listSettings.color.label")}
        <div className="flex flex-wrap justify-end gap-1.5" role="radiogroup" aria-label={t("listSettings.color.label")}>
          {LIST_COLOR_PALETTE.map(swatch => (
            <button
              key={swatch}
              type="button"
              role="radio"
              aria-checked={color.toLowerCase() === swatch}
              aria-label={swatch}
              data-testid={`project-settings-color-${swatch}`}
              onClick={() => setColor(swatch)}
              className={`h-6 w-6 rounded-full ring-offset-1 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand ${color.toLowerCase() === swatch ? "ring-2 ring-brand" : ""}`}
              style={{ backgroundColor: swatch }}
            />
          ))}
        </div>
      </div>
      <div className="border-t theme-border pt-3">
        <ProjectListsSection projectId={projectId} lists={lists} onChanged={() => void reloadLists()} onOpenList={onOpenList} />
      </div>
      {failed && <p role="alert" className="text-xs text-danger">{t("projectMode.settingsSaveFailed")}</p>}
    </form>
  )

  return (
    <>
      <SettingsModalShell
        open={open}
        onOpenChange={onOpenChange}
        testId="project-settings-dialog"
        footer={!hasMembers || tab === "admin" ? actions : undefined}
        header={<h2 className="text-lg font-semibold theme-text-primary">{t("projectMode.settingsTitle")}</h2>}
      >
        {hasMembers ? (
          <SettingsTabs
            tabs={tabs.map(id => ({ id, title: t(SETTINGS_TAB_TITLE_KEYS[id]) }))}
            active={tab}
            onChange={setTab}
          >
            <TabsContent value="members" className="mt-0">
              <ListMembership
                project={{ id: projectId, name: projectName }}
                currentUser={{ id: userId }}
                onLeftProject={() => {
                  onOpenChange(false)
                  onLeftProject?.()
                }}
              />
            </TabsContent>
            {tabs.includes("admin") && <TabsContent value="admin" className="mt-0">{admin}</TabsContent>}
            {tabs.includes("projectAgents") && (
              <TabsContent value="projectAgents" className="mt-0">
                {/* Mounted only while selected, as in list settings: its reads cost nothing until opened. */}
                {tab === "projectAgents" && (
                  <ListAgentsSettings
                    project={{ id: projectId, key: project?.key }}
                    lists={ownLists}
                    canEditSettings={canEditSettings}
                    statuses={columns}
                  />
                )}
              </TabsContent>
            )}
          </SettingsTabs>
        ) : (
          <div className="p-4">{admin}</div>
        )}
      </SettingsModalShell>
      <AccessChangeConfirm
        question={{ kind: "delete", projectId }}
        open={confirmingDelete}
        title={t("projectMode.deleteProjectConfirm", { name: projectName })}
        detail={t("projectMode.deleteProjectDetail")}
        confirmLabel={t("projectMode.deleteProjectAction")}
        busy={deleteBusy}
        error={deleteError}
        confirmTestId="projects-settings-delete-confirm"
        onCancel={() => {
          setConfirmingDelete(false)
          setDeleteError(null)
        }}
        onConfirm={() => void confirmDelete()}
      />
    </>
  )
}
