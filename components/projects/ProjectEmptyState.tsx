"use client"

import { AstridEmptyState } from "@/components/ui/astrid-empty-state"
import { emptyStateAnswer, webKeyForEmptyMessage } from "@/lib/empty-state-rule"

/**
 * What an empty project says, on its list and its board alike (ADEV-952): the words and the art are
 * astrid-core's `emptyState` rule, the same as a list's. A project with no lists says so; with
 * lists and no tasks, it says that.
 */
export function ProjectEmptyState({ listCount }: { listCount: number }) {
  return <AstridEmptyState messageKey={webKeyForEmptyMessage(emptyStateAnswer({ surface: "project", listCount }).messageKey)} />
}
