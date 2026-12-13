import { useCallback, useState } from "react"
import { useLoadedProjects } from "@/hooks/use-loaded-projects"

type NewList = { name: string; description: string; memberEmails: string[]; projectId?: string }

/**
 * Add list inside a project opens the same modal as All Lists, with "Shared with" pre-filled
 * to the project's members (ADEV-895); the created list joins the project.
 */
export function useAddListInProject(
  userEmail: string | null | undefined,
  setShowModal: (show: boolean) => void,
  createList: (listData: NewList) => Promise<void>,
) {
  const loadedProjects = useLoadedProjects()
  const [addListProject, setAddListProject] = useState<{ id: string; memberEmails: string[] } | null>(null)
  const openAddListInProject = useCallback((projectId: string) => {
    const project = loadedProjects.find(candidate => candidate.id === projectId)
    const me = userEmail?.toLowerCase()
    const emails = [project?.owner?.email, ...(project?.members ?? []).map(member => member.user?.email)]
      .filter((email): email is string => Boolean(email) && email?.toLowerCase() !== me)
    setAddListProject({ id: projectId, memberEmails: Array.from(new Set(emails)) })
    setShowModal(true)
  }, [loadedProjects, userEmail, setShowModal])
  const addListModalProps = {
    onClose: () => { setShowModal(false); setAddListProject(null) },
    onCreateList: (listData: NewList) => createList(addListProject ? { ...listData, projectId: addListProject.id } : listData),
    initialMemberEmails: addListProject?.memberEmails,
  }
  return { openAddListInProject, addListModalProps }
}
