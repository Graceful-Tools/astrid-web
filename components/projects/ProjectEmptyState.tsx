"use client"

import type { ReactNode } from "react"
import { FirstLoadGate } from "@/components/TaskManager/FirstLoadGate"
import { AstridEmptyState } from "@/components/ui/astrid-empty-state"
import { emptyStateAnswer, webKeyForEmptyMessage } from "@/lib/empty-state-rule"

/**
 * What an empty project says, on its list and its board alike (ADEV-952): the words and the art are
 * astrid-core's `emptyState` rule, the same as a list's. A project with no lists says so; with
 * lists and no tasks, it says that. Until the tasks have loaded once, FirstLoadGate answers
 * instead, and `children` (a surface's own hint beneath) wait with the words (ADEV-1328).
 */
export function ProjectEmptyState({ listCount, children }: { listCount: number; children?: ReactNode }) {
  return (
    <FirstLoadGate>
      <AstridEmptyState messageKey={webKeyForEmptyMessage(emptyStateAnswer({ surface: "project", listCount }).messageKey)} />
      {children}
    </FirstLoadGate>
  )
}
