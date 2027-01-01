"use client"

/**
 * The Members tab of project settings (ADEV-1632): the project's own people, in the roster a list in
 * it draws. This only reads who they are; `projectRoster` asks astrid-core what the reader may do.
 */
import { ProjectRoster } from "@/components/list-admin/ProjectRoster"
import { useAsyncData } from "@/hooks/useAsyncData"
import { useTranslations } from "@/lib/i18n/client"
import { fetchProjectMembers, projectRoster } from "@/lib/list-roster"

interface ProjectMembersProps {
  project: { id: string; name: string }
  userId: string
  /** The reader left the project, and with it the lists it gave them. */
  onLeftProject: () => void
}

export function ProjectMembers({ project, userId, onLeftProject }: ProjectMembersProps) {
  const { t } = useTranslations()
  const { data, error, refetch } = useAsyncData(signal => fetchProjectMembers(project.id, signal), { queryKey: project.id })

  if (!data) {
    return error ? <p role="alert" className="text-sm text-danger">{t("lists.membersManager.loadFailed")}</p> : null
  }
  return (
    <ProjectRoster
      userId={userId}
      roster={projectRoster(project, data, userId)}
      reload={refetch}
      leaveButton={!data.canManage}
      onLeftProject={onLeftProject}
    />
  )
}
