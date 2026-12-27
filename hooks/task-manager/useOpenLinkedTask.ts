import { useEffect, useRef } from "react"
import type { Task } from "@/types/task"

export interface UseOpenLinkedTaskProps {
  /** The task the URL names (`?task=`). It follows the URL, so a tapped row changes it too. */
  linkedTaskId?: string
  loading: boolean
  tasks: Task[]
  selectedTaskId: string
  setSelectedTaskId: (id: string) => void
  isMobile: boolean
  setMobileView?: (view: 'list' | 'task' | 'chat') => void
}

/** Opens the task a link names once it has loaded. On a phone that also means showing its details. */
export function useOpenLinkedTask({
  linkedTaskId, loading, tasks, selectedTaskId, setSelectedTaskId, isMobile, setMobileView,
}: UseOpenLinkedTaskProps): void {
  // The link the page opened with. The selection starts as that task, so "not selected yet" cannot
  // say whether it was shown (ADEV-1322). Once only: going back to the list must stay there.
  const unopenedLink = useRef(linkedTaskId)

  useEffect(() => {
    if (!linkedTaskId || loading || !tasks.some(t => t.id === linkedTaskId)) return
    if (selectedTaskId === linkedTaskId && unopenedLink.current !== linkedTaskId) return
    unopenedLink.current = undefined
    setSelectedTaskId(linkedTaskId)
    if (isMobile && setMobileView) requestAnimationFrame(() => setMobileView('task'))
  }, [linkedTaskId, loading, tasks, selectedTaskId, setSelectedTaskId, isMobile, setMobileView])
}
