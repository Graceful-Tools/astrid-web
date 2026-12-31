import { useCallback, useState } from "react"

type NewList = { name: string; description: string; memberEmails: string[]; projectId?: string }

/**
 * Add list inside a project opens the same modal as All Lists; the created list joins the project
 * (ADEV-895). Its people are on it by being in the project, so "Shared with" starts empty: a seat of
 * their own would survive their removal from the project (ADEV-1582).
 */
export function useAddListInProject(
  setShowModal: (show: boolean) => void,
  createList: (listData: NewList) => Promise<void>,
) {
  const [addListProjectId, setAddListProjectId] = useState<string | null>(null)
  const openAddListInProject = useCallback((projectId: string) => {
    setAddListProjectId(projectId)
    setShowModal(true)
  }, [setShowModal])
  const addListModalProps = {
    onClose: () => { setShowModal(false); setAddListProjectId(null) },
    onCreateList: (listData: NewList) => createList(addListProjectId ? { ...listData, projectId: addListProjectId } : listData),
  }
  return { openAddListInProject, addListModalProps }
}
