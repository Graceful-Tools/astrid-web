"use client"

import { useSyncExternalStore } from "react"
import { boardFitsBesideChat } from "@/lib/board-chat-fit"
import { getProjectBoardColumns } from "@/lib/project-status"
import { useProjectCustomStates } from "@/hooks/useProjectCustomStates"
import { useSelectedProjectId } from "@/hooks/use-selected-project"
import { useSidebarCollapsed } from "./useSidebarCollapsed"

function subscribeToResize(listener: () => void) {
  window.addEventListener("resize", listener)
  return () => window.removeEventListener("resize", listener)
}

const readWidth = () => window.innerWidth
// On the server and until hydration the panel is assumed to fit, so markup matches.
const serverWidth = () => Number.POSITIVE_INFINITY

/** Whether every board column fits at its minimum beside the message panel (ADEV-1174). */
export function useBoardFitsBesideChat(): boolean {
  const viewportWidth = useSyncExternalStore(subscribeToResize, readWidth, serverWidth)
  const customStates = useProjectCustomStates(useSelectedProjectId())
  const [sidebarCollapsed] = useSidebarCollapsed()
  return boardFitsBesideChat({
    viewportWidth,
    columnCount: getProjectBoardColumns(customStates).length,
    sidebarCollapsed,
  })
}
